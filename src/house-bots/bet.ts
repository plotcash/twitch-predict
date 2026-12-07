// One house bot bet (#155): balances, prepare, reconcile, check, sign, broadcast, confirm and submit. Never throws.
import {PublicKey,Transaction,TransactionExpiredBlockheightExceededError,TransactionInstruction,type Connection} from '@solana/web3.js';
import {BYTE_PROGRAM,BYTE_USDC_MINT,PLACE_BET_TOKEN} from '../markets/byte/program.js';
import type {ManagedInstruction} from '../plot/managed-wallet.js';
import type {ApiFailure,PlotSession} from './client.js';
import type {PlannedBet} from './plan.js';

export type BetFailure='closing'|'insufficient_usdc'|'insufficient_sol'|'expired'|'preflight_rejected'|'market_closed'|'limit'|'option_conflict'
  |'idempotency_conflict'|'intent_failed'|'unexpected_instruction'|'landed_with_error'|'api_unavailable'|'rpc_unavailable'|'rejected';
export type BetOutcome={kind:'placed';signature:string;status:'submitted'|'confirmed'}|{kind:'already_placed';status:string}|{kind:'failed';reason:BetFailure;detail?:string};
/** Failures that do not change by retrying while the market stays in the feed. */
export const TERMINAL_FAILURES:ReadonlySet<BetFailure>=new Set<BetFailure>(['market_closed','limit','option_conflict','idempotency_conflict','intent_failed','unexpected_instruction','landed_with_error','rejected']);
export type BotRpc=Pick<Connection,'getGenesisHash'|'getLatestBlockhash'|'confirmTransaction'|'getBalance'|'getParsedTokenAccountsByOwner'>;

type Route='prepare'|'reconcile'|'broadcast'|'submit';
const DONE=new Set(['submitted','confirmed']);
const short=(text:string)=>text.slice(0,200);
const failed=(reason:BetFailure,detail?:string):BetOutcome=>detail===undefined?{kind:'failed',reason}:{kind:'failed',reason,detail:short(detail)};
/** Network, 5xx or 409 without code: the server could not answer, nothing was refused. */
const transient=(error:ApiFailure)=>error.kind==='network'||error.status>=500||(error.status===409&&error.code===undefined);

/** The error table of the spec (§4). */
function apiFailure(route:Route,error:ApiFailure):BetOutcome{
  if(error.kind==='network'||error.status>=500)return failed('api_unavailable',error.message);
  const {status,code,message}=error;
  if(route==='prepare'&&status===409){
    if(code==='market_closed')return failed('market_closed',message);
    if(code==='option_conflict'||code==='stale_sequence')return failed('option_conflict',message);
    if(code===undefined)return failed('idempotency_conflict',message);
  }
  if(route==='prepare'&&status===422&&(code==='below_min'||code==='above_max'||code==='pool_full'))return failed('limit',message);
  if(route==='broadcast'&&status===409&&message.startsWith('This bet expired'))return failed('expired',message);
  if(route==='broadcast'&&status===422&&code==='preflight_rejected')return failed('preflight_rejected',message);
  // The server's own RPC failed or the operation is pending: worth another try.
  if(route!=='prepare'&&status===409&&code===undefined)return failed('api_unavailable',message);
  return failed('rejected',message);
}

/** The prepared instruction, only if it is exactly the requested first (nonce 0) PlaceBetToken on the feed's market, signed by the bot alone. */
function expectedInstruction(ix:ManagedInstruction,bet:PlannedBet,wallet:string):TransactionInstruction|null{
  try{
    if(ix.programId!==BYTE_PROGRAM||ix.accounts[0]?.pubkey!==bet.marketAccount)return null;
    const data=Buffer.from(ix.data,'base64');
    if(data.length!==33||!data.subarray(0,8).equals(PLACE_BET_TOKEN)||data[8]!==bet.option||data.readBigUInt64LE(9)!==bet.amount||data.readBigUInt64LE(17)!==0n)return null;
    const signers=new Set(ix.accounts.filter(account=>account.isSigner).map(account=>account.pubkey));
    if(signers.size!==1||!signers.has(wallet))return null;
    return new TransactionInstruction({programId:new PublicKey(ix.programId),keys:ix.accounts.map(account=>({pubkey:new PublicKey(account.pubkey),isSigner:account.isSigner,isWritable:account.isWritable})),data});
  }catch{return null;}
}

async function usdcUnits(rpc:BotRpc,owner:PublicKey):Promise<bigint>{
  const accounts=await rpc.getParsedTokenAccountsByOwner(owner,{mint:new PublicKey(BYTE_USDC_MINT)});
  return accounts.value.reduce((sum,entry)=>{
    const amount:unknown=entry.account.data.parsed?.info?.tokenAmount?.amount;
    return sum+(typeof amount==='string'&&/^[0-9]+$/.test(amount)?BigInt(amount):0n);
  },0n);
}

export async function placeBet(session:PlotSession,rpc:BotRpc,bet:PlannedBet,settings:{minSolLamports:number;closeMarginMs:number},now:()=>number):Promise<BetOutcome>{
  let stage:'api'|'rpc'='rpc';
  try{
    if(bet.closesAt-now()<=settings.closeMarginMs)return failed('closing');
    const wallet=session.wallet,owner=new PublicKey(wallet);
    const usdc=await usdcUnits(rpc,owner);
    if(usdc<bet.amount)return failed('insufficient_usdc',`have=${usdc} need=${bet.amount}`);
    const sol=await rpc.getBalance(owner);
    if(sol<settings.minSolLamports)return failed('insufficient_sol',`have=${sol} need=${settings.minSolLamports}`);

    stage='api';
    const prepared=await session.prepare(bet.idempotencyKey,{wallet,operation:'place_prediction',parameters:{marketIdentity:bet.marketIdentity,option:bet.option,amount:String(bet.amount),sequence:'0'}});
    if(!prepared.ok)return apiFailure('prepare',prepared.error);
    const intent=prepared.value;
    let status=intent.status;
    if(status==='prepared'){
      const reconciled=await session.reconcile(intent.id);
      // The recovery behind the reconcile can fail for a wallet the server does not manage. Signing anyway is safe:
      // the bet account with nonce 0 is unique on-chain and the broadcast preflight rejects a second one.
      if(reconciled.ok)status=reconciled.value.status;
      else if(!transient(reconciled.error))return apiFailure('reconcile',reconciled.error);
    }
    if(DONE.has(status))return {kind:'already_placed',status};
    if(status==='failed')return failed('intent_failed');
    if(status!=='prepared')return failed('rejected',`intent status ${status}`);
    if(!(Date.parse(intent.expiresAt)>now()))return failed('expired');
    const ix=expectedInstruction(intent.instruction,bet,wallet);
    if(!ix)return failed('unexpected_instruction');

    stage='rpc';
    const {blockhash,lastValidBlockHeight}=await rpc.getLatestBlockhash('confirmed');
    const tx=new Transaction({feePayer:owner,blockhash,lastValidBlockHeight}).add(ix);
    session.sign(tx);
    stage='api';
    const sent=await session.broadcast(intent.id,tx.serialize().toString('base64'));
    if(!sent.ok)return apiFailure('broadcast',sent.error);
    const signature=sent.value.signature;

    stage='rpc';
    let landedError:unknown;
    try{landedError=(await rpc.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed')).value.err;}
    catch(error){
      if(error instanceof TransactionExpiredBlockheightExceededError)return failed('expired');
      // The bet may have landed anyway. The server reads the chain itself, so a submit it accepts records it.
      stage='api';
      const late=await session.submit(intent.id,signature);
      if(late.ok)return late.value.status==='failed'?failed('intent_failed'):{kind:'placed',signature:late.value.signature,status:late.value.status};
      return failed('rpc_unavailable',error instanceof Error?error.message:undefined);
    }

    stage='api';
    const done=await session.submit(intent.id,signature);
    // Landed with an error: the submit above lets the server mark it failed.
    if(landedError)return failed('landed_with_error',JSON.stringify(landedError));
    if(!done.ok)return apiFailure('submit',done.error);
    if(done.value.status==='failed')return failed('intent_failed');
    return {kind:'placed',signature:done.value.signature,status:done.value.status};
  }catch(error){
    return failed(stage==='rpc'?'rpc_unavailable':'api_unavailable',error instanceof Error?error.message:undefined);
  }
}
