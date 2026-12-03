import {createHash} from 'node:crypto';
import type {Pool} from 'pg';

export type TwitchEvent={id:string;broadcaster:string;prediction:string;kind:'lock'|'resolve'|'cancel';winner?:string;source:'eventsub'|'helix'|'streamer'};
/** Implementations authenticate EventSub/OAuth or query Helix before returning events. */
export interface VerifiedTwitchSource { poll():Promise<TwitchEvent[]> }
/** Commands must be idempotent and reconciled against chain state by their implementation. */
export interface PlotMarketChain { lock(broadcaster:string,prediction:string):Promise<void|string>; resolve(broadcaster:string,prediction:string,winner:string):Promise<void|string>; cancel(broadcaster:string,prediction:string):Promise<void|string> }
export class TwitchProjection {
 constructor(private pool:Pool,private namespace:string){}
 async register(actor:{wallet:string|null;twitch:{id:string;login?:string;displayName?:string}|null},input:{broadcaster:string;prediction:string;outcomes:string[];closesAt:string;timeoutAt:string;title?:string;labels?:Record<string,string>}){
  if(!actor.wallet||actor.twitch?.id!==input.broadcaster)throw new Error('Broadcaster and wallet verification required');
  const close=Date.parse(input.closesAt),timeout=Date.parse(input.timeoutAt);
  if(!input.prediction||input.outcomes.length<2||input.outcomes.length>6||new Set(input.outcomes).size!==input.outcomes.length||input.outcomes.some(x=>!x)||!Number.isFinite(close)||!Number.isFinite(timeout)||close>=timeout)throw new Error('Invalid market');
  // The Twitch id is the identity; login and display name are a label snapshot for readers and search.
  const login=actor.twitch?.login?.trim().toLowerCase()||null,name=actor.twitch?.displayName?.trim()||null;
  const result=await this.pool.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,broadcaster_login,broadcaster_name)
   VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb,$10,$11) ON CONFLICT(namespace,broadcaster,prediction) DO UPDATE SET prediction=excluded.prediction,
   broadcaster_login=COALESCE(excluded.broadcaster_login,plot_twitch_markets.broadcaster_login),broadcaster_name=COALESCE(excluded.broadcaster_name,plot_twitch_markets.broadcaster_name)
   WHERE plot_twitch_markets.wallet=excluded.wallet AND plot_twitch_markets.outcomes=excluded.outcomes AND plot_twitch_markets.closes_at=excluded.closes_at AND plot_twitch_markets.timeout_at=excluded.timeout_at AND plot_twitch_markets.title IS NOT DISTINCT FROM excluded.title AND plot_twitch_markets.outcome_labels IS NOT DISTINCT FROM excluded.outcome_labels RETURNING prediction`,[this.namespace,input.broadcaster,input.prediction,actor.wallet,JSON.stringify(input.outcomes),input.closesAt,input.timeoutAt,input.title??null,JSON.stringify(input.labels??null),login,name]);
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

/** `pool` is the total on-chain stake in base units when the adapter can read it. */
export type ChainMarketState={phase:'open'|'locked'|'resolved'|'canceled';winner?:string;pool?:bigint};
export interface ReconciledPlotMarketChain extends PlotMarketChain { read(broadcaster:string,prediction:string):Promise<ChainMarketState>;exists?(broadcaster:string,prediction:string):Promise<boolean>;create?(input:{broadcaster:string;prediction:string;outcomes:string[];close:number;timeout:number;wallet:string}):Promise<string> }
// A send's blockhash expires within about a minute. Past this age a command the chain still does not reflect never
// landed and never will, so it may be claimed again; until then it stays ambiguous and is not retransmitted.
export const STALE_COMMAND_SECONDS=120;
type MarketRow={broadcaster:string;prediction:string;outcomes:string[];wallet:string;phase:string;winner:string|null;closes_at:Date;timeout_at:Date};
async function claim(pool:Pool,namespace:string,m:MarketRow,operation:string,decision:string){
 // The chain still shows the state that called for this operation, so an old attempt with an expired blockhash was dropped.
 await pool.query(`DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4 AND submitted_at<now()-make_interval(secs=>$5)`,[namespace,m.broadcaster,m.prediction,operation,STALE_COMMAND_SECONDS]);
 // The primary key makes the API and the worker race safely: only one of them reserves and sends.
 const reserved=await pool.query('INSERT INTO plot_private.plot_chain_commands(namespace,broadcaster,prediction,operation,decision) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING operation',[namespace,m.broadcaster,m.prediction,operation,decision]);
 return !!reserved.rowCount;
}
async function record(pool:Pool,namespace:string,m:MarketRow,operation:string,signature:void|string){
 if(signature)await pool.query('UPDATE plot_private.plot_chain_commands SET signature=$5 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4',[namespace,m.broadcaster,m.prediction,operation,signature]);
}
/** Observes one market on-chain and submits at most its next operation. Shared by the API (right after a streamer acts) and the worker. */
export async function reconcileTwitchMarket(pool:Pool,namespace:string,chain:ReconciledPlotMarketChain,m:MarketRow,now=Date.now()):Promise<'settled'|'submitted'|'waiting'>{
 if(chain.exists&&chain.create&&!await chain.exists(m.broadcaster,m.prediction)){
  const close=Math.floor(new Date(m.closes_at).getTime()/1000),timeout=Math.floor(new Date(m.timeout_at).getTime()/1000);
  // Never created and already past its close (plus margin for a create still finalizing): nothing can happen to it any more.
  if(now>=close*1000+60_000){await pool.query('UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now() WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND chain_settled_at IS NULL',[namespace,m.broadcaster,m.prediction]);return 'settled';}
  if(m.phase!=='open'||close<=Math.floor(now/1000)+15||timeout<=close)return 'waiting';
  if(!await claim(pool,namespace,m,'create','create'))return 'waiting';
  await record(pool,namespace,m,'create',await chain.create({broadcaster:m.broadcaster,prediction:m.prediction,outcomes:m.outcomes,close,timeout,wallet:m.wallet}));
  return 'submitted';
 }
 const state=await chain.read(m.broadcaster,m.prediction);
 if(state.phase==='resolved'||state.phase==='canceled'){
  // Keep the projection in step when the chain ended the market on its own (no bets, timeout).
  if(state.phase==='canceled'&&(m.phase==='open'||m.phase==='locked'))await pool.query(`UPDATE plot_private.plot_twitch_markets SET phase='canceled',source='chain' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND phase IN ('open','locked')`,[namespace,m.broadcaster,m.prediction]);
  // A settled market has no further chain operation, so the worker stops reading it. Claims and refunds are per position.
  await pool.query('UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now() WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND chain_settled_at IS NULL',[namespace,m.broadcaster,m.prediction]);
  return 'settled';
 }
 let operation:'lock'|'cancel'|'resolve'|null=null,decision='';
 // A market that closed without a single bet has nothing to resolve: cancel it at close instead of waiting for the timeout.
 const closedEmpty=state.pool===0n&&now>=new Date(m.closes_at).getTime();
 if(closedEmpty||now>=new Date(m.timeout_at).getTime()||m.phase==='canceled'){operation='cancel';decision='cancel';}
 else if(state.phase==='open'&&(m.phase==='locked'||m.phase==='resolved'||now>=new Date(m.closes_at).getTime())){operation='lock';decision='lock';}
 else if(state.phase==='locked'&&m.phase==='resolved'&&m.winner&&now>=new Date(m.closes_at).getTime()){operation='resolve';decision=m.winner;}
 if(!operation||!await claim(pool,namespace,m,operation,decision))return 'waiting';
 const signature=operation==='lock'?await chain.lock(m.broadcaster,m.prediction):operation==='cancel'?await chain.cancel(m.broadcaster,m.prediction):await chain.resolve(m.broadcaster,m.prediction,decision);
 await record(pool,namespace,m,operation,signature);
 return 'submitted';
}
/** Advances one market right away, e.g. after the streamer creates, closes or resolves it, instead of waiting for the worker. */
export async function advanceTwitchMarket(pool:Pool,namespace:string,chain:ReconciledPlotMarketChain,broadcaster:string,prediction:string,now=Date.now()){
 const {rows}=await pool.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND chain_settled_at IS NULL',[namespace,broadcaster,prediction]);
 return rows[0]?reconcileTwitchMarket(pool,namespace,chain,rows[0],now):'settled';
}
/** A cycle only submits the next operation after observing chain state; adapters reconcile ambiguous submissions. */
export async function reconcileTwitchMarkets(pool:Pool,namespace:string,chain:ReconciledPlotMarketChain,now=Date.now(),canRun:()=>Promise<boolean>=async()=>true){
 // Settled markets are never read again: the cycle costs the live markets, not the whole history.
 const {rows}=await pool.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND chain_settled_at IS NULL ORDER BY closes_at',[namespace]);
 let failure:unknown;
 for(const m of rows){
  if(!await canRun())break;
  // One market failing (RPC hiccup, ambiguous send) must not hold back the others; the first error still surfaces.
  try{await reconcileTwitchMarket(pool,namespace,chain,m,now);}catch(error){failure??=error;}
 }
 if(failure)throw failure;
}
/** Caller supplies only events authenticated by its EventSub/Helix adapter. */
export async function runTwitchCycle(source:VerifiedTwitchSource,projection:TwitchProjection,pool:Pool,namespace:string,chain:ReconciledPlotMarketChain){
 try{for(const event of await source.poll())await projection.ingest(event);}
 finally{await reconcileTwitchMarkets(pool,namespace,chain);}
}
