import {createHash} from 'node:crypto';
import {PublicKey,Transaction,type Connection,type Keypair,type TokenBalance} from '@solana/web3.js';
import type {Pool} from 'pg';
import {z} from 'zod';
import {Accounts} from '../cloud/accounts.js';
import {marketFact,type Analytics} from '../cloud/analytics.js';
import type {Database} from '../cloud/database.js';
import {twitchMarketHash} from '../cloud/plot/identity.js';
import {ManagedIntents,type ManagedIntentRecovery,type ManagedRentFunding} from '../cloud/plot/managed-intents.js';
import {usdcBalanceUnits} from '../cloud/plot/onramp.js';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {buildBytePlaceBet,bytePlaceBetRequest} from './byte/bet-builder.js';
import {byteLifecycle,type ByteAlert} from './byte/lifecycle.js';
import {BytePartnerClient} from './byte/partner-client.js';
import {bytePayout} from './byte/payout.js';
import {BYTE_MIN_BET,BYTE_PROGRAM,BYTE_PROVIDER_ID,BYTE_USDC_DECIMALS,BYTE_USDC_MINT,DEVNET_GENESIS,decodePlaceBetToken,type PlaceBet} from './byte/program.js';
import {ProviderError,type MarketActor,type MarketProvider,type ProviderAction} from './provider.js';
import {recoverIntentOwner} from './solana-provider.js';

/** What Byte borrows from the PLOT runtime: the devnet RPC, the sponsor database and its rent and recovery settings. */
export type ByteRuntime={connection:Connection;sponsorPool:Pool;rentFunding:ManagedRentFunding;managedRecovery?:ManagedIntentRecovery;sponsor:Keypair;genesis:string};
type StoredAccount={pubkey:string;isSigner:boolean;isWritable:boolean};
type Bet={status:string;bet:PlaceBet;address:string};
type Position=PlotAccount['positions'][number];

const notFound=()=>new ProviderError('Not supported by this provider',404);
const INTENT_ACTIONS:readonly ProviderAction[]=['intent.prepare','intent.get','intent.recover','intent.reconcile','intent.submit','intent.broadcast'];
/** Each Byte bet opens its own `bet` account, so its rent top-up is scoped to the market and the nonce. */
const rentScope=(parameters:unknown)=>{
  const {marketIdentity,sequence}=bytePlaceBetRequest.shape.parameters.parse(parameters);
  return createHash('sha256').update(`${marketIdentity}:${sequence}`).digest('hex');
};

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
  // Fallback claim after Byte's grace period: the sponsor only pays fees; funds go to each bet's bettor.
  const payout=bytePayout({database,sponsorPool,connection,sponsor:runtime.sponsor,binding:(broadcaster,prediction)=>lifecycle.binding(broadcaster,prediction),now:d.now});
  const lifecycle=byteLifecycle({database,partner,connection,alert,now:d.now,payout});
  const accounts=new Accounts(database);
  const managed=new ManagedIntents(sponsorPool,buildBytePlaceBet({database,sponsorPool,partner,connection,now:d.now}),connection,new PublicKey(BYTE_PROGRAM),
    undefined,runtime.rentFunding,runtime.managedRecovery,rentScope);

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

  const requireWallet=async(actor:MarketActor)=>{if(!actor.wallet||!await accounts.ownsWallet(actor.id,actor.wallet))throw new ProviderError('Wallet no longer linked',403);return actor.wallet;};
  /** Only Byte intents of this wallet; PLOT intents share the table. */
  const ownIntent=async(wallet:string,rawId:unknown)=>{
    const id=z.string().uuid().parse(rawId);
    const {rows}=await sponsorPool.query<{id:string;user_id:string;status:string;program_id:string;instruction:string;accounts:StoredAccount[];open:boolean}>(
      'SELECT id,user_id,status,program_id,instruction,accounts,expires_at>now() AS open FROM plot_managed_intents WHERE id=$1 AND wallet=$2 AND program_id=$3',[id,wallet,BYTE_PROGRAM]);
    if(!rows[0])throw new ProviderError('Intent not found',404);
    return rows[0];
  };
  // Best effort: Byte indexes the bet sooner when told which market it landed in.
  const chainSync=async(account:string,wallet:string)=>{
    try{
      const {rows}=await database.query<{provider_market_id:string}>(
        "SELECT provider_market_id FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2 AND provider_market_id IS NOT NULL AND phase IN ('open','locked')",
        [database.namespace,BYTE_PROVIDER_ID]);
      const found=(await Promise.allSettled(rows.map(row=>partner.market(row.provider_market_id))))
        .find(entry=>entry.status==='fulfilled'&&entry.value.chain.market===account);
      if(found?.status==='fulfilled')await partner.chainSync(found.value.id,wallet);
    }catch{/* The bet is already verified on-chain. */}
  };
  /** CA-14: bytes the wallet signed as fee payer, carrying exactly the prepared instruction and nothing else. */
  const broadcast=async(wallet:string,intent:Awaited<ReturnType<typeof ownIntent>>,raw:string)=>{
    if(intent.status!=='prepared'||!intent.open)throw new ProviderError('This bet expired. Nothing was charged.',409);
    const invalid=()=>new ProviderError('The signed transaction does not match the prepared bet.',422);
    let tx:Transaction;
    try{tx=Transaction.from(Buffer.from(raw,'base64'));}catch{throw invalid();}
    if(!tx.verifySignatures()||tx.feePayer?.toBase58()!==wallet||tx.instructions.length!==1)throw invalid();
    const [ix]=tx.instructions;
    const same=ix.programId.toBase58()===intent.program_id&&ix.data.toString('base64')===intent.instruction&&ix.keys.length===intent.accounts.length
      &&ix.keys.every((key,i)=>key.pubkey.toBase58()===intent.accounts[i].pubkey&&key.isSigner===intent.accounts[i].isSigner&&key.isWritable===intent.accounts[i].isWritable);
    if(!same)throw invalid();
    return {signature:await connection.sendRawTransaction(tx.serialize(),{preflightCommitment:'confirmed'})};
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
    async invoke(action,actor,input){
      if(!INTENT_ACTIONS.includes(action))throw notFound();
      const wallet=await requireWallet(actor),body=input.body;
      if(action==='intent.prepare'){
        if(body.operation==='claim')throw notFound(); // Byte pays out on its own; Plot's fallback claim runs server-side.
        const parsed=bytePlaceBetRequest.parse(body);
        if(parsed.wallet!==wallet)throw new ProviderError('Wallet mismatch',403);
        if(actor.isStreamer)throw new ProviderError('Streamer accounts cannot bet',403);
        const key=z.string().min(1).max(128).parse(input.key),previous=await recoverIntentOwner(sponsorPool,'plot_managed_intents',wallet,{key});
        return managed.prepare({userId:previous?.user_id??actor.id,idempotencyKey:key,...parsed});
      }
      const intent=await ownIntent(wallet,input.id);
      if(action==='intent.get'||action==='intent.recover')return managed.getIntent(intent.user_id,intent.id);
      if(action==='intent.reconcile')return managed.reconcile(intent.user_id,intent.id);
      if(action==='intent.broadcast')return broadcast(wallet,intent,z.string().min(1).max(2000).parse(body.transaction));
      const submitted=await managed.submit(intent.user_id,intent.id,z.string().min(64).max(90).parse(body.signature));
      await chainSync(intent.accounts[0].pubkey,wallet);
      return submitted;
    },
    /** CA-21/22: a card top-up only for this wallet's prepared, unexpired Byte bet on this market, for its amount. */
    async fundingTarget(actor,market,intentId){
      const id=z.string().uuid().safeParse(intentId);
      const {rows}=id.success?await sponsorPool.query<{status:string;program_id:string;instruction:string;accounts:StoredAccount[];open:boolean}>(
        'SELECT status,program_id,instruction,accounts,expires_at>now() AS open FROM plot_managed_intents WHERE id=$1 AND wallet=$2',[id.data,actor.wallet]):{rows:[]};
      const intent=rows[0];
      if(!intent)throw new ProviderError('Intent not found',404);
      if(intent.program_id!==BYTE_PROGRAM)throw new ProviderError('Not a Byte bet',422);
      if(intent.status!=='prepared'||!intent.open)throw new ProviderError('This bet expired. Nothing was charged.',409);
      const bound=await lifecycle.binding(market.broadcaster,market.prediction);
      if(!bound||intent.accounts[0]?.pubkey!==bound.market.chain.market)throw new ProviderError('This bet belongs to another market.',409);
      const bet=decodePlaceBetToken({programId:intent.program_id,accounts:intent.accounts,data:intent.instruction});
      return {mint:BYTE_USDC_MINT,requiredUnits:bet.amount};
    },
    managedWalletConfig(){throw notFound();},
    paymentBalance:async wallet=>String(await usdcBalanceUnits(connection,wallet)),
    blockhash:()=>connection.getLatestBlockhash('confirmed'),
    async onramp(){throw notFound();},
    // The sponsor pool and the RPC belong to the PLOT runtime, which closes them.
    async close(){},
  };
}
