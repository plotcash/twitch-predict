import {PublicKey,Transaction,type Connection,type Keypair} from '@solana/web3.js';
import type {Pool} from 'pg';
import type {Database} from '../../cloud/database.js';
import type {ByteBinding,ByteLifecycleDeps} from './lifecycle.js';
import {BYTE_PROGRAM,BYTE_PROVIDER_ID,betAddress,buildClaimToken,createAtaIdempotent,decodeByteMarketAccount,decodePlaceBetToken,type PlaceBet} from './program.js';

export type BytePayout=(broadcaster:string,prediction:string,o:{single:boolean;canRun:()=>Promise<boolean>})=>Promise<number>;
type StoredAccount={pubkey:string;isSigner:boolean;isWritable:boolean};
type OpenBet=PlaceBet&{address:string};

const GRACE_MS=600_000,CLAIMS_PER_TRANSACTION=4;

/**
 * Plot's fallback claim for the bets it placed on Byte, once Byte's own crank had 10 minutes to pay them. The sponsor signs
 * only as fee payer (and pays the bettor's token account if missing); the program sends the funds to `bet.bettor` and the
 * bet's rent back to its payer, the bettor. Returns how many of those bets are still open.
 */
export function bytePayout(d:{database:Database;sponsorPool:Pool;connection:Pick<Connection,'getAccountInfo'|'getLatestBlockhash'|'sendRawTransaction'|'confirmTransaction'>;
  sponsor:Keypair;binding:(broadcaster:string,prediction:string)=>Promise<ByteBinding|null>;alert?:ByteLifecycleDeps['alert'];graceMs?:number;now?:()=>number}):BytePayout{
  const {database,sponsorPool,connection,sponsor}=d,graceMs=d.graceMs??GRACE_MS,now=d.now??Date.now,settlePending=new Set<string>();
  const isOpen=async(address:string)=>!!await connection.getAccountInfo(new PublicKey(address),'confirmed');
  const stillOpen=async(bets:OpenBet[])=>(await Promise.all(bets.map(async bet=>await isOpen(bet.address)?bet:null))).filter(bet=>bet!==null);

  /** The bets Plot verified on this market, each owned by the wallet that placed it. */
  const placed=async(market:string):Promise<OpenBet[]>=>{
    const {rows}=await sponsorPool.query<{wallet:string;program_id:string;instruction:string;accounts:StoredAccount[]}>(
      `SELECT wallet,program_id,instruction,accounts FROM plot_managed_intents
        WHERE program_id=$1 AND operation='place_prediction' AND status IN ('submitted','confirmed') AND accounts->0->>'pubkey'=$2`,[BYTE_PROGRAM,market]);
    return rows.map(row=>{
      const bet=decodePlaceBetToken({programId:row.program_id,accounts:row.accounts,data:row.instruction});
      if(bet.market!==market||bet.bettor!==row.wallet)throw new Error('Byte intent of another wallet');
      return {...bet,address:betAddress(market,bet.bettor,bet.nonce)};
    });
  };

  const send=async(bets:OpenBet[])=>{
    const payer=sponsor.publicKey.toBase58(),{blockhash,lastValidBlockHeight}=await connection.getLatestBlockhash('confirmed');
    const tx=new Transaction({feePayer:sponsor.publicKey,blockhash,lastValidBlockHeight});
    for(const bet of bets)tx.add(createAtaIdempotent(payer,bet.bettor),buildClaimToken({market:bet.market,bettor:bet.bettor,nonce:bet.nonce,rentPayer:bet.bettor}));
    tx.sign(sponsor);
    const signature=await connection.sendRawTransaction(tx.serialize(),{preflightCommitment:'confirmed'});
    const {value}=await connection.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
    if(value.err)throw new Error(`Byte claim failed: ${JSON.stringify(value.err)}`);
  };

  return async(broadcaster,prediction,o)=>{
    const bound=await d.binding(broadcaster,prediction);
    if(!bound)return 0; // Never created on Byte: nothing to pay.
    const key=`${bound.pm}:open`;
    const pending=await stillOpen(await placed(bound.market.chain.market));
    if(!pending.length){settlePending.delete(key);return 0;}
    const {rows}=await database.query<{chain_settled_at:Date|null}>(
      'SELECT chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND provider_id=$4',
      [database.namespace,broadcaster,prediction,BYTE_PROVIDER_ID]);
    const settledAt=rows[0]?.chain_settled_at;
    // Byte pays seconds after settling; Plot steps in only if its bets are still open after the grace period.
    if(!settledAt||now()-settledAt.getTime()<graceMs)return pending.length;
    // Byte answered the settlement but its on-chain transaction failed (#175: `chain.settled` false, RPC 429): the market is still
    // open on-chain, so no claim can land. Only Byte's authority can settle it; the operator is told once per market and state
    // and Plot tries again later. An account that exists but does not decode is alerted and fails closed the same way.
    const account=await connection.getAccountInfo(new PublicKey(bound.market.chain.market),'confirmed');
    const onChain=decodeByteMarketAccount(account,bound.market.pools.length,bound.pm);
    if(!onChain&&account){
      settlePending.delete(key);
      await d.alert?.('account_undecodable',{broadcaster,prediction,detail:bound.pm});
      return pending.length;
    }
    if(onChain&&!onChain.settled){
      if(!settlePending.has(key)){
        settlePending.add(key);
        await d.alert?.('settle_pending',{broadcaster,prediction,detail:bound.pm});
      }
      return pending.length;
    }
    settlePending.delete(key);
    const size=o.single?1:CLAIMS_PER_TRANSACTION;let failure:unknown;
    for(let i=0;i<pending.length;i+=size){
      if(!await o.canRun())break;
      try{await send(pending.slice(i,i+size));}catch(error){failure??=error;}
    }
    if(failure)throw failure;
    return (await stillOpen(pending)).length;
  };
}
