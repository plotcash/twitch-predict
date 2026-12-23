import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {TwitchGame} from '../../twitch-stream.js';
import {ProviderError} from '../../markets/provider.js';
import {PLOT_PROVIDER_ID} from './market-queries.js';

export type TwitchEvent={id:string;broadcaster:string;prediction:string;kind:'lock'|'resolve'|'cancel';winner?:string;source:'eventsub'|'helix'|'streamer'};
/** Implementations authenticate EventSub/OAuth or query Helix before returning events. */
export interface VerifiedTwitchSource { poll():Promise<TwitchEvent[]> }
/** Commands must be idempotent and reconciled against chain state by their implementation. */
export interface PlotMarketChain { lock(broadcaster:string,prediction:string):Promise<void|string>; resolve(broadcaster:string,prediction:string,winner:string):Promise<void|string>; cancel(broadcaster:string,prediction:string):Promise<void|string> }
export class TwitchProjection {
 constructor(private pool:Pool,private namespace:string,private creationProvider='solana-devnet',private writer: Pick<PoolClient,'query'>=pool){}
 async register(actor:{wallet:string|null;twitch:{id:string;login?:string;displayName?:string}|null},input:{broadcaster:string;prediction:string;outcomes:string[];closesAt:string;timeoutAt:string;title?:string;labels?:Record<string,string>;operatorManaged?:boolean;game?:TwitchGame|null;backedOutcome?:string|null}){
  if(!actor.wallet||actor.twitch?.id!==input.broadcaster)throw new Error('Broadcaster and wallet verification required');
  const close=Date.parse(input.closesAt),timeout=Date.parse(input.timeoutAt);
  // New markets have two options. Larger ones created before this rule still run and are paid.
  if(!input.prediction||input.outcomes.length!==2||new Set(input.outcomes).size!==input.outcomes.length||input.outcomes.some(x=>!x)||!Number.isFinite(close)||!Number.isFinite(timeout)||close>=timeout)throw new Error('Invalid market');
  // The option viewers can back with a bounty; none (NULL) means the market takes no bounties.
  const backedOutcome=input.backedOutcome??null;
  if(backedOutcome!==null&&!input.outcomes.includes(backedOutcome))throw new Error('Invalid backed outcome');
  // The game is the one at creation: a retry never moves the market to another category.
  // The Twitch id is the identity; login and display name are a label snapshot for readers and search.
  const login=actor.twitch?.login?.trim().toLowerCase()||null,name=actor.twitch?.displayName?.trim()||null;
  // Games are added the first time a market needs them; a category Twitch renamed takes its new name.
  if(input.game)await this.writer.query('INSERT INTO plot_private.games(id,name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET name=excluded.name WHERE games.name<>excluded.name',[input.game.id,input.game.name]);
  const result=await this.writer.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,broadcaster_login,broadcaster_name,operator_managed,provider_id,game_id,backed_outcome)
   VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15) ON CONFLICT(namespace,broadcaster,prediction) DO UPDATE SET prediction=excluded.prediction,
   broadcaster_login=COALESCE(excluded.broadcaster_login,plot_twitch_markets.broadcaster_login),broadcaster_name=COALESCE(excluded.broadcaster_name,plot_twitch_markets.broadcaster_name)
   WHERE plot_twitch_markets.wallet=excluded.wallet AND plot_twitch_markets.operator_managed=excluded.operator_managed AND plot_twitch_markets.outcomes=excluded.outcomes AND plot_twitch_markets.closes_at=excluded.closes_at AND plot_twitch_markets.timeout_at=excluded.timeout_at AND plot_twitch_markets.title IS NOT DISTINCT FROM excluded.title AND plot_twitch_markets.outcome_labels IS NOT DISTINCT FROM excluded.outcome_labels AND plot_twitch_markets.backed_outcome IS NOT DISTINCT FROM excluded.backed_outcome RETURNING prediction`,[this.namespace,input.broadcaster,input.prediction,actor.wallet,JSON.stringify(input.outcomes),input.closesAt,input.timeoutAt,input.title??null,JSON.stringify(input.labels??null),login,name,input.operatorManaged??false,this.creationProvider,input.game?.id??null,backedOutcome]);
  if(!result.rowCount)throw new Error('Market conflict');
 }
 async ingest(event:TwitchEvent){
  if(!event.id||!event.broadcaster||!event.prediction||!['lock','resolve','cancel'].includes(event.kind)||!['eventsub','helix','streamer'].includes(event.source))throw new Error('Invalid event');
  const fingerprint=createHash('sha256').update(JSON.stringify([event.broadcaster,event.prediction,event.kind,event.winner??null,event.source])).digest('hex');
  const c=await this.pool.connect();try{await c.query('BEGIN');
   const market=await c.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 FOR UPDATE',[this.namespace,event.broadcaster,event.prediction]);
   if(!market.rowCount)throw new Error('Unknown market');const m=market.rows[0];
   const prior=await c.query('INSERT INTO plot_private.plot_twitch_events(namespace,event_id,fingerprint) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id',[this.namespace,event.id,fingerprint]);
   if(!prior.rowCount){const existing=await c.query('SELECT fingerprint FROM plot_private.plot_twitch_events WHERE namespace=$1 AND event_id=$2',[this.namespace,event.id]);if(existing.rows[0].fingerprint!==fingerprint)throw new Error('Event conflict');await c.query('COMMIT');return;}
   if(event.kind==='resolve'&&(!event.winner||!m.outcomes.includes(event.winner)))throw new Error('Invalid outcome');
   if(!['resolved','canceled'].includes(m.phase)){
    const phase=event.kind==='lock'?'locked':event.kind==='resolve'?'resolved':'canceled';
    await c.query('UPDATE plot_private.plot_twitch_markets SET phase=$4,winner=$5,source=$6 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[this.namespace,event.broadcaster,event.prediction,phase,event.winner??null,event.source]);
   }
   await c.query('COMMIT');
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 }
}

/** The program rejected the resolve; the worker still retries it until timeout and logs the code. */
export class ResolveRejectedError extends Error {
 constructor(message='Resolve rejected by the program',readonly code?:string){super(message);this.name='ResolveRejectedError';}
}
function programRejectionCode(error:unknown){
 if(error instanceof ResolveRejectedError&&error.code)return error.code;
 const logs=error&&typeof error==='object'&&'logs' in error&&Array.isArray((error as {logs?:unknown}).logs)?(error as {logs:string[]}).logs:[];
 for(const line of [...logs,error instanceof Error?error.message:''])if(typeof line==='string'){
  const match=line.match(/custom program error: (0x[0-9a-fA-F]+)/);
  if(match)return match[1];
 }
 return null;
}
/** `pool` is the total on-chain stake in base units and `sides` how many options have any of it, when the adapter can read them. */
export type ChainMarketState={phase:'open'|'locked'|'resolved'|'canceled';winner?:string;pool?:bigint;sides?:number};
export interface ReconciledPlotMarketChain extends PlotMarketChain { read(broadcaster:string,prediction:string):Promise<ChainMarketState>;exists?(broadcaster:string,prediction:string):Promise<boolean>;create?(input:{broadcaster:string;prediction:string;outcomes:string[];close:number;timeout:number;wallet:string}):Promise<string>;landed?(signature:string):Promise<boolean>;/** Pays a finished market and returns how many payouts were still owed. Providers that pay on their own omit it. */payOut?(broadcaster:string,prediction:string,options:{single:boolean;canRun:()=>Promise<boolean>}):Promise<number> }
// A send fetches its blockhash right before signing, and `sent_at` is stamped once the send call returns or fails, so
// the blockhash is older than `sent_at`. A finalized blockhash is valid for well under this window after that.
export const STALE_COMMAND_SECONDS=120;
/** Failed resolves keep backing off up to this cap until the market resolves or its timeout cancels it. */
export const RESOLVE_MAX_RETRY_SECONDS=1800;
const RESOLVE_RETRY_SECONDS=120;
type MarketRow={provider_id:string;provider_market_id?:string|null;broadcaster_login?:string|null;broadcaster:string;prediction:string;outcomes:string[];wallet:string;phase:string;winner:string|null;closes_at:Date;timeout_at:Date;chain_settled_at?:Date|null;resolve_attempts?:number;resolve_retry_at?:Date|string|null};
/** Told once per market, by the process that recorded the end of its chain life. Must not throw. */
export type MarketSettled=(market:{broadcaster:string;prediction:string;broadcaster_login?:string|null},result:'resolved'|'canceled'|'never_created')=>void;
type Command={signature:string|null;sent:string|null;age:number|null;submitted:string;waiting:number|null};
async function claim(pool:Pool,namespace:string,chain:ReconciledPlotMarketChain,m:MarketRow,operation:string,decision:string){
 const key=[namespace,m.broadcaster,m.prediction,operation];
 const {rows}=await pool.query<Command>('SELECT signature,sent_at::text AS sent,extract(epoch FROM now()-sent_at)::float8 AS age,submitted_at::text AS submitted,extract(epoch FROM now()-submitted_at)::float8 AS waiting FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4',key);
 const prior=rows[0];
 if(prior){
  if(prior.sent===null){
   // A process that claimed the command and died before stamping sent_at leaves it reserved with no signature. Give it the
   // same stale window (a create is never reclaimed: Byte's body changes with the window and needs its own resolution).
   if(operation==='create'||prior.waiting===null||prior.waiting<STALE_COMMAND_SECONDS)return false;
   // Compare-and-delete: if another process already re-claimed it, submitted_at changed and this deletes nothing.
   await pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4 AND sent_at IS NULL AND submitted_at::text=$5',[...key,prior.submitted]);
  }else{
   // Retry only with evidence: the send finished long enough ago for its blockhash to expire, and its signature, if any, never executed on-chain.
   if(prior.age===null||prior.age<STALE_COMMAND_SECONDS)return false;
   if(prior.signature){if(!chain.landed||await chain.landed(prior.signature))return false;}
   // Compare-and-delete: if another process already re-claimed it, sent_at changed and this deletes nothing.
   await pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4 AND sent_at::text=$5',[...key,prior.sent]);
  }
 }
 // The primary key makes the API and the worker race safely: only one of them reserves and sends.
 const reserved=await pool.query('INSERT INTO plot_private.plot_chain_commands(namespace,broadcaster,prediction,operation,decision) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING operation',[...key,decision]);
 return !!reserved.rowCount;
}
async function send(pool:Pool,namespace:string,m:MarketRow,operation:string,submit:()=>Promise<void|string>){
 let signature:void|string=undefined;
 try{signature=await submit();}
 finally{await pool.query('UPDATE plot_private.plot_chain_commands SET signature=COALESCE($5,signature),sent_at=now() WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4',[namespace,m.broadcaster,m.prediction,operation,signature??null]);}
}
/** Records a failed resolve: alerts once on the first failure, then backs off until timeout. */
async function failedResolve(pool:Pool,namespace:string,m:MarketRow,error:unknown){
 const code=programRejectionCode(error);
 const {rows}=await pool.query<{resolve_attempts:number}>(`UPDATE plot_private.plot_twitch_markets
  SET resolve_attempts=resolve_attempts+1,
   resolve_retry_at=now()+LEAST($4::double precision,$5::double precision*power(2,LEAST(resolve_attempts,20)))*interval '1 second'
  WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND chain_settled_at IS NULL
  RETURNING resolve_attempts`,[namespace,m.broadcaster,m.prediction,RESOLVE_MAX_RETRY_SECONDS,RESOLVE_RETRY_SECONDS]);
 if(rows[0]?.resolve_attempts===1)console.error(JSON.stringify({event:'plot_resolve_failed',broadcaster:m.broadcaster,prediction:m.prediction,...(code?{code}:{})}));
}
/** A market that was never created is final this long after its close, so a create still finalizing is not cut short. */
const NEVER_CREATED_GRACE_MS=60_000;
/** The only write of a market's end of life, in one UPDATE. `onSettled` is told once, by the process that wrote it. */
async function settleMarket(pool:Pool,namespace:string,m:MarketRow,result:Parameters<MarketSettled>[1],onSettled?:MarketSettled,winner?:string):Promise<boolean>{
 // A market never created has no chain life and nobody to pay: it ends canceled and paid in the same write. One already resolved or canceled keeps its phase.
 // It also takes a market a release before #136 settled but left open or locked; that one keeps its settled and paid timestamps and is not told again.
 // One canceled on-chain ends canceled in the same write, so a crash between the two never leaves it settled but open. A resolved chain state
 // moves the projection to resolved with the chain's winner in that same write too.
 const sql=result==='never_created'
  ?"UPDATE plot_private.plot_twitch_markets SET chain_settled_at=COALESCE(chain_settled_at,now()),payouts_settled_at=COALESCE(payouts_settled_at,now()),phase=CASE WHEN phase IN ('open','locked') THEN 'canceled' ELSE phase END WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND (provider_market_id IS NULL OR provider_market_id !~ '^pm_') AND (chain_settled_at IS NULL OR phase IN ('open','locked'))"
  :result==='canceled'
  ?"UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now(),phase='canceled',winner=NULL,source='chain' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND chain_settled_at IS NULL"
  :"UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now(),phase=CASE WHEN phase='resolved' THEN phase ELSE 'resolved' END,winner=COALESCE($4,winner),source=CASE WHEN phase='resolved' THEN source ELSE 'chain' END WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND chain_settled_at IS NULL";
 const {rowCount}=await pool.query(sql,result==='resolved'?[namespace,m.broadcaster,m.prediction,winner??null]:[namespace,m.broadcaster,m.prediction]);
 if(rowCount&&!m.chain_settled_at)onSettled?.(m,result);
 return !!rowCount;
}
/** Observes one market on-chain and submits at most its next operation. Shared by the API (right after a streamer acts) and the worker. */
export async function reconcileTwitchMarket(pool:Pool,namespace:string,chain:ReconciledPlotMarketChain,m:MarketRow,now=Date.now(),onSettled?:MarketSettled):Promise<'settled'|'submitted'|'waiting'>{
 if(chain.exists&&chain.create&&!await chain.exists(m.broadcaster,m.prediction)){
  const close=Math.floor(new Date(m.closes_at).getTime()/1000),timeout=Math.floor(new Date(m.timeout_at).getTime()/1000);
  // Never created and already past its close (plus margin for a create still finalizing): nothing can happen to it any more.
  if(now>=close*1000+NEVER_CREATED_GRACE_MS)return await settleMarket(pool,namespace,m,'never_created',onSettled)?'settled':'waiting';
  if(m.phase!=='open'||close<=Math.floor(now/1000)+15||timeout<=close)return 'waiting';
  if(!await claim(pool,namespace,chain,m,'create','create'))return 'waiting';
  await send(pool,namespace,m,'create',()=>chain.create!({broadcaster:m.broadcaster,prediction:m.prediction,outcomes:m.outcomes,close,timeout,wallet:m.wallet}));
  return 'submitted';
 }
 const state=await chain.read(m.broadcaster,m.prediction);
 if(state.phase==='resolved'||state.phase==='canceled'){
  // Keep the projection in step when the chain ended the market on its own (no bets, bets on one side only, timeout):
  // settleMarket writes the phase, winner and source in the same UPDATE as chain_settled_at.
  // A settled market has no further chain operation, so the worker stops reading it. `payFinishedMarkets` takes it from here.
  return await settleMarket(pool,namespace,m,state.phase,onSettled,state.phase==='resolved'?state.winner:undefined)?'settled':'waiting';
 }
 let operation:'lock'|'cancel'|'resolve'|null=null,decision='';
 // A market that closed without a single bet has nothing to resolve: cancel it at close instead of waiting for the timeout.
 const closedEmpty=state.pool===0n&&now>=new Date(m.closes_at).getTime();
 // With bets on a single option there is nobody to win from: cancel, so every bet is refunded and no fee is charged.
 // Only a locked market has final stakes; an open one may still receive a bet on the other side that this read misses.
 const oneSided=state.phase==='locked'&&state.sides===1;
 if(closedEmpty||oneSided||now>=new Date(m.timeout_at).getTime()||m.phase==='canceled'){operation='cancel';decision='cancel';}
 else if(state.phase==='open'&&(m.phase==='locked'||m.phase==='resolved'||now>=new Date(m.closes_at).getTime())){operation='lock';decision='lock';}
 else if(state.phase==='locked'&&m.phase==='resolved'&&m.winner&&now>=new Date(m.closes_at).getTime()){operation='resolve';decision=m.winner;}
 if(operation==='resolve'&&(m.resolve_retry_at?new Date(m.resolve_retry_at).getTime():0)>now)return 'waiting';
 if(!operation||!await claim(pool,namespace,chain,m,operation,decision))return 'waiting';
 const op=operation;
 try{await send(pool,namespace,m,op,()=>op==='lock'?chain.lock(m.broadcaster,m.prediction):op==='cancel'?chain.cancel(m.broadcaster,m.prediction):chain.resolve(m.broadcaster,m.prediction,decision));}
 catch(error){if(op==='resolve')await failedResolve(pool,namespace,m,error);throw error;}
 return 'submitted';
}
type MarketLifecycle = ReconciledPlotMarketChain | ((providerId:string)=>ReconciledPlotMarketChain);
const lifecycleFor=(chain:MarketLifecycle,market:MarketRow)=>typeof chain==='function'?chain(market.provider_id):chain;

/** Advances one market right away, e.g. after the streamer creates, closes or resolves it, instead of waiting for the worker. */
export async function advanceTwitchMarket(pool:Pool,namespace:string,chain:MarketLifecycle,broadcaster:string,prediction:string,now=Date.now(),onSettled?:MarketSettled){
 const {rows}=await pool.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND chain_settled_at IS NULL',[namespace,broadcaster,prediction]);
 return rows[0]?reconcileTwitchMarket(pool,namespace,lifecycleFor(chain,rows[0]),rows[0],now,onSettled):'settled';
}
const NEVER_CREATED_SWEEP_TIMEOUT_MS=15_000,PRESENT_RECHECK_MS=5*60_000;
/** Markets whose provider still had them when the legacy settled-open check asked: re-ask after a while, not every cycle. */
const presentUntil=new Map<string,number>();
/** Makes the stored projection follow a final resolved/canceled chain view for markets already settled, without a chain read. */
async function syncSettledMarketPhases(pool:Pool,namespace:string){
 await pool.query(`UPDATE plot_private.plot_twitch_markets m
  SET phase=CASE WHEN v.view->>'chainStatus'='canceled' THEN 'canceled' ELSE 'resolved' END,
      winner=CASE WHEN v.view->>'chainStatus'='canceled' THEN NULL ELSE m.winner END,
      source='chain'
  FROM plot_private.plot_market_views v
  WHERE v.namespace=m.namespace AND v.broadcaster=m.broadcaster AND v.prediction=m.prediction
   AND m.namespace=$1 AND m.chain_settled_at IS NOT NULL AND v.final AND v.view IS NOT NULL
   AND v.view->>'chainStatus' IN ('resolved','canceled')
   AND ((v.view->>'chainStatus'='canceled' AND m.phase<>'canceled')
     OR (v.view->>'chainStatus'='resolved' AND m.phase<>'resolved'))`,[namespace]);
}
/** Settles the markets past their close that the provider never created. It skips Solana, which has an on-chain account that the reconcile cycle reads. It only asks `exists`, so it never waits on the lifecycle of another market. */
export async function sweepNeverCreatedMarkets(pool:Pool,namespace:string,chain:MarketLifecycle,now=Date.now(),canRun:()=>Promise<boolean>=async()=>true,onSettled?:MarketSettled,timeoutMs=NEVER_CREATED_SWEEP_TIMEOUT_MS){
 await syncSettledMarketPhases(pool,namespace);
 // Also the ones a release before #136 settled without ending: settled but still open or locked, with no stored chain view to say they ever existed.
 // Newly expired unsettled markets come first so a legacy row the provider still has never delays them.
 const {rows}=await pool.query<MarketRow>(`SELECT * FROM plot_private.plot_twitch_markets m WHERE namespace=$1 AND provider_id<>$3 AND (provider_market_id IS NULL OR provider_market_id !~ '^pm_') AND closes_at<=$2
  AND (chain_settled_at IS NULL OR (phase IN ('open','locked') AND NOT EXISTS (SELECT 1 FROM plot_private.plot_market_views v WHERE v.namespace=m.namespace AND v.broadcaster=m.broadcaster AND v.prediction=m.prediction AND v.view IS NOT NULL)))
  ORDER BY (chain_settled_at IS NULL) DESC,closes_at`,[namespace,new Date(now-NEVER_CREATED_GRACE_MS),PLOT_PROVIDER_ID]);
 for(const [key,until] of presentUntil)if(until<=now)presentUntil.delete(key);
 let failure:unknown;
 for(const m of rows){
  if(!await canRun())break;
  const key=`${namespace}:${m.broadcaster}:${m.prediction}`;
  if(m.chain_settled_at&&(presentUntil.get(key)??0)>now)continue;
  let timer:NodeJS.Timeout|undefined;
  try{
   let lifecycle:ReconciledPlotMarketChain;
   try{lifecycle=lifecycleFor(chain,m);}
   catch(error){
    if(error instanceof ProviderError&&error.status===503){await settleMarket(pool,namespace,m,'never_created',onSettled);continue;}
    throw error;
   }
   if(!lifecycle.exists||!lifecycle.create)continue;
   const exists=await Promise.race([lifecycle.exists(m.broadcaster,m.prediction),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Market existence check timed out')),timeoutMs);})]);
   if(!exists)await settleMarket(pool,namespace,m,'never_created',onSettled);
   else if(m.chain_settled_at)presentUntil.set(key,now+PRESENT_RECHECK_MS);
  }catch(error){failure??=error;}
  finally{clearTimeout(timer);}
 }
 if(failure)throw failure;
}
/** A cycle only submits the next operation after observing chain state; adapters reconcile ambiguous submissions. */
export async function reconcileTwitchMarkets(pool:Pool,namespace:string,chain:MarketLifecycle,now=Date.now(),canRun:()=>Promise<boolean>=async()=>true,onSettled?:MarketSettled){
 // Settled markets are never read again: the cycle costs the live markets, not the whole history.
 const {rows}=await pool.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND chain_settled_at IS NULL ORDER BY closes_at',[namespace]);
 let failure:unknown;
 for(const m of rows){
  if(!await canRun())break;
  let lifecycle:ReconciledPlotMarketChain;
  try{lifecycle=lifecycleFor(chain,m);}
  catch(error){
   // A provider this process does not know can never create the market. Once past its close nothing can happen to it, so it ends here instead of waiting forever.
   if(error instanceof ProviderError&&error.status===503&&!m.provider_market_id&&now>=new Date(m.closes_at).getTime()+NEVER_CREATED_GRACE_MS){await settleMarket(pool,namespace,m,'never_created',onSettled);continue;}
   failure??=error;continue;
  }
  // One market failing (RPC hiccup, ambiguous send) must not hold back the others; the first error still surfaces.
  try{await reconcileTwitchMarket(pool,namespace,lifecycle,m,now,onSettled);}catch(error){failure??=error;}
 }
 if(failure)throw failure;
}
/** Long enough for the payouts just sent to finalize, then longer after each try that left some owed. */
const PAYOUT_RETRY_SECONDS=20,PAYOUT_MAX_RETRY_SECONDS=6*3600;
/** Sends winners and refunds to their wallets once the market is final. A market is done when a later read owes nothing. */
export async function payFinishedMarkets(pool:Pool,namespace:string,chain:MarketLifecycle,canRun:()=>Promise<boolean>=async()=>true,limit=20,onPaid?:(market:Parameters<MarketSettled>[0],attempts:number)=>void){
 // Fresh markets go first, so old ones that keep failing never delay a payout.
 const {rows}=await pool.query<MarketRow&{payouts_attempts:number}>(`SELECT * FROM plot_private.plot_twitch_markets
  WHERE namespace=$1 AND chain_settled_at IS NOT NULL AND payouts_settled_at IS NULL AND (payouts_retry_at IS NULL OR payouts_retry_at<=now())
  ORDER BY payouts_attempts,chain_settled_at DESC LIMIT $2`,[namespace,limit]);
 let failure:unknown;
 for(const m of rows){
  if(!await canRun())break;
  const key=[namespace,m.broadcaster,m.prediction];
  try{
   const lifecycle=lifecycleFor(chain,m);
   // After a first try, one payout per transaction: a single bad position cannot hold back the rest.
   const owed=lifecycle.payOut?await lifecycle.payOut(m.broadcaster,m.prediction,{single:m.payouts_attempts>0,canRun}):0;
   if(owed===0){
    const {rowCount}=await pool.query('UPDATE plot_private.plot_twitch_markets SET payouts_settled_at=now() WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND payouts_settled_at IS NULL',key);
    if(rowCount)onPaid?.(m,m.payouts_attempts);
    continue;
   }
  }catch(error){failure??=error;}
  await pool.query(`UPDATE plot_private.plot_twitch_markets SET payouts_attempts=payouts_attempts+1,payouts_retry_at=now()+$4*interval '1 second'
   WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3`,[...key,Math.min(PAYOUT_MAX_RETRY_SECONDS,PAYOUT_RETRY_SECONDS*2**Math.min(m.payouts_attempts,20))]);
 }
 if(failure)throw failure;
}
/** Caller supplies only events authenticated by its EventSub/Helix adapter. */
export async function runTwitchCycle(source:VerifiedTwitchSource,projection:TwitchProjection,pool:Pool,namespace:string,chain:ReconciledPlotMarketChain){
 try{for(const event of await source.poll())await projection.ingest(event);}
 finally{await reconcileTwitchMarkets(pool,namespace,chain);}
}
