// One house bot bet (#155): on-chain check, balances, prepare, reconcile, check, sign, broadcast, confirm and submit. Never throws.
import {PublicKey,Transaction,TransactionExpiredBlockheightExceededError,TransactionInstruction,type Connection} from '@solana/web3.js';
import {BYTE_USDC_MINT,betAddress,decodePlaceBetToken} from '../markets/byte/program.js';
import type {ManagedInstruction} from '../plot/managed-wallet.js';
import type {ApiFailure,PlotSession} from './client.js';
import type {PlannedBet} from './plan.js';

export type BetFailure='closing'|'insufficient_usdc'|'insufficient_sol'|'expired'|'preflight_rejected'|'market_closed'|'limit'|'option_conflict'
  |'intent_failed'|'unexpected_instruction'|'landed_with_error'|'api_unavailable'|'rpc_unavailable'|'rejected';
export type BetOutcome={kind:'placed';signature:string;status:'submitted'|'confirmed'}|{kind:'already_placed';status:string;signature?:string;detail?:string}|{kind:'failed';reason:BetFailure;detail?:string};
/** Failures that do not change by retrying while the market stays in the feed. */
export const TERMINAL_FAILURES:ReadonlySet<BetFailure>=new Set<BetFailure>(['market_closed','limit','option_conflict','intent_failed','unexpected_instruction','landed_with_error','rejected']);
export type BotRpc=Pick<Connection,'getGenesisHash'|'getLatestBlockhash'|'confirmTransaction'|'getBalance'|'getParsedTokenAccountsByOwner'|'getAccountInfo'|'getSignaturesForAddress'>;

type Route='prepare'|'reconcile'|'broadcast'|'submit';
const DONE=new Set(['submitted','confirmed']);
/** Signatures of the bet account read to find the one that created it. */
const SIGNATURE_PAGE=20;
const short=(text:string)=>text.slice(0,200);
const failed=(reason:BetFailure,detail?:string):BetOutcome=>detail===undefined?{kind:'failed',reason}:{kind:'failed',reason,detail:short(detail)};
/** Network, 5xx or the API rate limit (429: auth 120/min, public 1200/min): retried on the next tick, never within it. */
const busy=(error:ApiFailure)=>error.kind==='network'||error.status>=500||error.status===429;
/** Network, 5xx, 429 or 409 without code: the server could not answer, nothing was refused. */
const transient=(error:ApiFailure)=>busy(error)||(error.kind==='http'&&error.status===409&&error.code===undefined);

/** The error table of the spec (§4). */
function apiFailure(route:Route,error:ApiFailure):BetOutcome{
  if(error.kind==='network'||busy(error))return failed('api_unavailable',error.message);
  const {status,code,message}=error;
  if(route==='prepare'&&status===409){
    if(code==='market_closed')return failed('market_closed',message);
    if(code==='option_conflict'||code==='stale_sequence')return failed('option_conflict',message);
  }
  if(route==='prepare'&&status===422&&(code==='below_min'||code==='above_max'||code==='pool_full'))return failed('limit',message);
  if(route==='broadcast'&&status===409&&message.startsWith('This bet expired'))return failed('expired',message);
  if(route==='broadcast'&&status===422&&code==='preflight_rejected')return failed('preflight_rejected',message);
  // Any server exception that is not a refusal (its RPC or database failed, an operation is pending) answers 409 without
  // code, on every route. A reused key with another body answers the same, but the key is deterministic: worth another try.
  if(status===409&&code===undefined)return failed('api_unavailable',message);
  return failed('rejected',message);
}

/**
 * The prepared instruction, only if it is exactly the requested first (nonce 0) PlaceBetToken on the feed's market for the bot,
 * with the exact layout (9 accounts, the bot as bettor and payer, the only signer) and minWeight 0, as the server builds it.
 */
function expectedInstruction(ix:ManagedInstruction,bet:PlannedBet,wallet:string):TransactionInstruction|null{
  try{
    const placed=decodePlaceBetToken(ix);
    if(placed.market!==bet.marketAccount||placed.bettor!==wallet||placed.option!==bet.option||placed.amount!==bet.amount||placed.nonce!==0n||placed.minWeight!==0n)return null;
    return new TransactionInstruction({programId:new PublicKey(ix.programId),keys:ix.accounts.map(account=>({pubkey:new PublicKey(account.pubkey),isSigner:account.isSigner,isWritable:account.isWritable})),data:Buffer.from(ix.data,'base64')});
  }catch{return null;}
}

/**
 * The bet account with nonce 0 exists: this bot already bet here, maybe with a signature it lost. The oldest successful
 * signature of the account created it; the submit records it in Plot. Final once the submit answers or refuses for good;
 * a transient submit failure or a missing signature is retried (the account stays, so the retry is idempotent).
 */
async function recordLanded(session:PlotSession,rpc:BotRpc,intentId:string,account:PublicKey):Promise<BetOutcome>{
  const history=await rpc.getSignaturesForAddress(account,{limit:SIGNATURE_PAGE},'confirmed');
  const signature=history.filter(entry=>!entry.err).at(-1)?.signature;
  if(!signature)return failed('rpc_unavailable','no signature found');
  const submitted=await session.submit(intentId,signature);
  if(submitted.ok)return {kind:'already_placed',status:submitted.value.status,signature,detail:`submit ${submitted.value.status}`};
  if(transient(submitted.error))return failed('api_unavailable',submitted.error.message);
  return {kind:'already_placed',status:'on_chain',signature,detail:short(`submit failed: ${submitted.error.message}`)};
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
    // Neither the server nor this process may know the signature of a bet that landed (lost after the broadcast), and
    // the bet may have spent the last USDC or SOL of the bot: read the chain before the balances.
    const betAccount=new PublicKey(betAddress(bet.marketAccount,wallet,0n));
    const landed=Boolean(await rpc.getAccountInfo(betAccount,'confirmed'));
    if(!landed){
      const usdc=await usdcUnits(rpc,owner);
      if(usdc<bet.amount)return failed('insufficient_usdc',`have=${usdc} need=${bet.amount}`);
      const sol=await rpc.getBalance(owner);
      if(sol<settings.minSolLamports)return failed('insufficient_sol',`have=${sol} need=${settings.minSolLamports}`);
    }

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
    if(landed){stage='rpc';return await recordLanded(session,rpc,intent.id,betAccount);}
    if(!(Date.parse(intent.expiresAt)>now()))return failed('expired');
    const ix=expectedInstruction(intent.instruction,bet,wallet);
    if(!ix)return failed('unexpected_instruction');

    stage='rpc';
    const {blockhash,lastValidBlockHeight}=await rpc.getLatestBlockhash('confirmed');
    const tx=new Transaction({feePayer:owner,blockhash,lastValidBlockHeight}).add(ix);
    session.sign(tx);
    stage='api';
    const sent=await session.broadcast(intent.id,tx.serialize().toString('base64'));
    if(!sent.ok){
      const refused=apiFailure('broadcast',sent.error);
      // The bet account appeared after the check above: retrying would be rejected forever.
      stage='rpc';
      if(refused.kind==='failed'&&refused.reason==='preflight_rejected'&&await rpc.getAccountInfo(betAccount,'confirmed'))return await recordLanded(session,rpc,intent.id,betAccount);
      return refused;
    }
    const signature=sent.value.signature;

    stage='rpc';
    let landedError:unknown;
    try{landedError=(await rpc.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed')).value.err;}
    catch(error){
      if(error instanceof TransactionExpiredBlockheightExceededError)return failed('expired');
      // The bet may have landed anyway. The server reads the chain itself, so a submit it accepts records it.
      stage='api';
      const late=await session.submit(intent.id,signature);
      if(late.ok)return late.value.status==='failed'?failed('intent_failed'):{kind:'placed',signature:late.value.signature??signature,status:late.value.status};
      return failed('rpc_unavailable',error instanceof Error?error.message:undefined);
    }

    stage='api';
    const done=await session.submit(intent.id,signature);
    // Landed with an error: the submit above lets the server mark it failed.
    if(landedError)return failed('landed_with_error',JSON.stringify(landedError));
    if(!done.ok)return apiFailure('submit',done.error);
    if(done.value.status==='failed')return failed('intent_failed');
    return {kind:'placed',signature:done.value.signature??signature,status:done.value.status};
  }catch(error){
    return failed(stage==='rpc'?'rpc_unavailable':'api_unavailable',error instanceof Error?error.message:undefined);
  }
}
