import {PublicKey,type Connection,type Keypair,type TokenBalance} from '@solana/web3.js';
import type {Pool} from 'pg';
import {marketFact,type Analytics} from '../cloud/analytics.js';
import type {Database} from '../cloud/database.js';
import {twitchMarketHash} from '../cloud/plot/identity.js';
import type {ManagedIntentRecovery,ManagedRentFunding} from '../cloud/plot/managed-intents.js';
import {usdcBalanceUnits} from '../cloud/plot/onramp.js';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {byteLifecycle,type ByteAlert} from './byte/lifecycle.js';
import {BytePartnerClient} from './byte/partner-client.js';
import {BYTE_MIN_BET,BYTE_PROGRAM,BYTE_PROVIDER_ID,BYTE_USDC_DECIMALS,BYTE_USDC_MINT,DEVNET_GENESIS,decodePlaceBetToken,type PlaceBet} from './byte/program.js';
import {ProviderError,type MarketProvider} from './provider.js';

/** What Byte borrows from the PLOT runtime: the devnet RPC, the sponsor database and its rent and recovery settings. */
export type ByteRuntime={connection:Connection;sponsorPool:Pool;rentFunding:ManagedRentFunding;managedRecovery?:ManagedIntentRecovery;sponsor:Keypair;genesis:string};
type StoredAccount={pubkey:string;isSigner:boolean;isWritable:boolean};
type Bet={status:string;bet:PlaceBet;address:string};
type Position=PlotAccount['positions'][number];

const notFound=()=>new ProviderError('Not supported by this provider',404);

/**
 * USDC markets on Byte's devnet program. Plot creates, resolves and voids them through the partner API; positions are the
 * bets Plot verified on-chain, and delivery is observed from the closed `bet` accounts. Building it makes no network call.
 */
export function createByteUsdcProvider(d:{database:Database;key:string;runtime:ByteRuntime;env:NodeJS.ProcessEnv;analytics?:Analytics;fetch?:typeof fetch;now?:()=>number}):MarketProvider{
  const {database,runtime,analytics}=d,{connection,sponsorPool}=runtime;
  if(runtime.genesis!==DEVNET_GENESIS)throw new Error('byte-usdc-devnet requires Solana devnet');
  const partner=new BytePartnerClient({key:d.key,base:d.env.BYTE_BASE_URL||undefined,fetch:d.fetch,now:d.now});
  // The operator sees which market needs attention; never the key nor Byte's response.
  const alert=(event:ByteAlert,m:{broadcaster:string;prediction:string})=>{
    console.error(JSON.stringify({event:`byte_${event}`,broadcaster:m.broadcaster,prediction:m.prediction}));
    if(event==='create_ambiguous')analytics?.fact('market_create_ambiguous',marketFact(m));
  };
  const lifecycle=byteLifecycle({database,partner,connection,alert,now:d.now});

  const bets=async(wallet:string):Promise<Bet[]>=>{
    const {rows}=await sponsorPool.query<{status:string;program_id:string;instruction:string;accounts:StoredAccount[]}>(
      "SELECT status,program_id,instruction,accounts FROM plot_managed_intents WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction' AND status IN ('submitted','confirmed')",
      [wallet,BYTE_PROGRAM]);
    return rows.map(row=>{
      const bet=decodePlaceBetToken({programId:row.program_id,accounts:row.accounts,data:row.instruction});
      if(bet.bettor!==wallet)throw new Error('Byte intent of another wallet');
      return {status:row.status,bet,address:row.accounts[4].pubkey};
    });
  };

  // A closed `bet` stays closed: the USDC its closing transaction paid the bettor is kept per address.
  const received=new Map<string,bigint>();
  const delivery=async({bet,address}:Bet):Promise<{closed:boolean;amount:bigint|null}>=>{
    const known=received.get(address);
    if(known!==undefined)return {closed:true,amount:known};
    if(await connection.getAccountInfo(new PublicKey(address),'confirmed'))return {closed:false,amount:null};
    const [last]=await connection.getSignaturesForAddress(new PublicKey(address),{limit:1},'confirmed');
    const tx=last&&!last.err?await connection.getTransaction(last.signature,{commitment:'confirmed',maxSupportedTransactionVersion:0}):null;
    if(!tx?.meta||tx.meta.err)return {closed:true,amount:null};
    const usdc=(balances:TokenBalance[]|null|undefined)=>(balances??[]).filter(entry=>entry.owner===bet.bettor&&entry.mint===BYTE_USDC_MINT)
      .reduce((sum,entry)=>sum+BigInt(entry.uiTokenAmount.amount),0n);
    const amount=usdc(tx.meta.postTokenBalances)-usdc(tx.meta.preTokenBalances);
    if(amount<0n)return {closed:true,amount:null};
    received.set(address,amount);
    return {closed:true,amount};
  };

  const position=async(broadcaster:string,prediction:string,byMarket:Map<string,Bet[]>):Promise<Position|null>=>{
    const bound=await lifecycle.binding(broadcaster,prediction),placed=bound&&byMarket.get(bound.market.chain.market);
    if(!bound||!placed?.length)return null;
    const option=placed[0].bet.option,optionId=bound.outcomes[option];
    if(optionId===undefined||placed.some(entry=>entry.bet.option!==option))throw new Error('Invalid Byte position');
    const stake=placed.reduce((sum,entry)=>sum+entry.bet.amount,0n),state=await lifecycle.read(broadcaster,prediction);
    let payout:string|null=null,claimed=false;
    if(state.phase==='canceled'){
      payout=stake.toString();
      claimed=(await Promise.all(placed.map(delivery))).every(entry=>entry.closed);
    }else if(state.phase==='resolved'&&state.winner!==undefined){
      if(state.winner!==optionId){payout='0';claimed=true;}
      else{
        const observed=await Promise.all(placed.map(delivery));
        if(observed.every(entry=>entry.closed&&entry.amount!==null)){payout=observed.reduce((sum,entry)=>sum+entry.amount!,0n).toString();claimed=true;}
      }
    }
    return {marketId:`${broadcaster}:${prediction}`,optionId,optionIndex:option,sequence:String(placed.length),stake:stake.toString(),payout,claimed,chainStatus:state.phase};
  };

  return {
    config:{id:BYTE_PROVIDER_ID,network:'devnet',asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:BYTE_USDC_DECIMALS},execution:'solana',program:BYTE_PROGRAM,mint:BYTE_USDC_MINT},
    packages:()=>({offers:[]}),
    marketIdentity:twitchMarketHash,
    lifecycle,
    async marketView(broadcaster,prediction){
      const bound=await lifecycle.binding(broadcaster,prediction);
      if(!bound)throw new ProviderError('Market not created',409);
      const {market,outcomes}=bound;
      if(market.pools.length!==outcomes.length)throw new Error('Option mapping mismatch');
      const [state,config]=await Promise.all([lifecycle.read(broadcaster,prediction),partner.config()]);
      return {chainStatus:state.phase,options:outcomes.map((id,optionIndex)=>({id,optionIndex,stake:market.pools[optionIndex].toString()})),
        streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,
        venue:{by:'Byte',account:market.chain.market,minBet:BYTE_MIN_BET.toString(),maxBet:config.maxBet.toString(),maxPool:config.maxPool.toString()}};
    },
    async account(wallet,markets){
      const [placed,balance]=await Promise.all([bets(wallet),usdcBalanceUnits(connection,wallet)]);
      const readStatus=placed.some(entry=>entry.status==='submitted')?'confirming' as const:'finalized' as const;
      const byMarket=new Map<string,Bet[]>();
      for(const entry of placed)byMarket.set(entry.bet.market,[...byMarket.get(entry.bet.market)??[],entry]);
      const positions=placed.length?(await Promise.all(markets.map(m=>position(m.broadcaster,m.prediction,byMarket)))).filter(entry=>entry!==null):[];
      return {wallet,balance:balance.toString(),readStatus,positions};
    },
    async invoke(){throw notFound();},
    managedWalletConfig(){throw notFound();},
    paymentBalance:async wallet=>String(await usdcBalanceUnits(connection,wallet)),
    blockhash:()=>connection.getLatestBlockhash('confirmed'),
    async onramp(){throw notFound();},
    // The sponsor pool and the RPC belong to the PLOT runtime, which closes them.
    async close(){},
  };
}
