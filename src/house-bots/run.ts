// The house bots runner (#155): devnet guard, one tick over the feed, log once per cause, and the poll loop.
import {DEVNET_GENESIS} from '../markets/byte/program.js';
import {TERMINAL_FAILURES,placeBet,type BotRpc} from './bet.js';
import type {PlotSession} from './client.js';
import {planBets,type BotId,type PlannedBet} from './plan.js';

export const MIN_POLL_MS=15_000;
export type HouseBotsSettings={amount:bigint|null;pollMs:number;closeMarginMs:number;minSolLamports:number};
export type LogLine={event:string;[field:string]:unknown};
export type HouseBotsDeps={sessions:Record<BotId,PlotSession>;rpc:BotRpc;settings:HouseBotsSettings;now:()=>number;
  log:(line:LogLine)=>void;sleep:(ms:number,signal:AbortSignal)=>Promise<void>};
type Guard={ok:true}|{ok:false;reason:'network';network:string}|{ok:false;reason:'genesis'}|{ok:false;reason:'api_unavailable'|'rpc_unavailable';step:string};

/** What this process already logged and which (bot, market) pairs are done, while their market stays in the feed. */
export class Reporter{
  readonly #log:(line:LogLine)=>void;
  /** key → market it belongs to (null: global). */
  readonly #logged=new Map<string,string|null>();
  /** market → bots done with it. */
  readonly #settled=new Map<string,Set<BotId>>();
  constructor(log:(line:LogLine)=>void){this.#log=log;}
  once(key:string,line:LogLine):void{
    if(this.#logged.has(key))return;
    this.#logged.set(key,typeof line.marketId==='string'?line.marketId:null);
    this.#log(line);
  }
  settle(bot:BotId,marketId:string):void{
    const bots=this.#settled.get(marketId)??new Set<BotId>();
    bots.add(bot);this.#settled.set(marketId,bots);
  }
  isSettled(bot:BotId,marketId:string):boolean{return this.#settled.get(marketId)?.has(bot)??false;}
  clear(prefix:string):void{for(const key of [...this.#logged.keys()])if(key.startsWith(prefix))this.#logged.delete(key);}
  forget(activeMarketIds:ReadonlySet<string>):void{
    for(const [key,marketId] of [...this.#logged])if(marketId!==null&&!activeMarketIds.has(marketId))this.#logged.delete(key);
    for(const marketId of [...this.#settled.keys()])if(!activeMarketIds.has(marketId))this.#settled.delete(marketId);
  }
}

/** Devnet only: the API says devnet and the RPC has the devnet genesis. An unreachable API or RPC is not a refusal. */
export async function guard(session:PlotSession,rpc:BotRpc):Promise<Guard>{
  const config=await session.config();
  if(!config.ok)return {ok:false,reason:'api_unavailable',step:'config'};
  if(config.value.network!=='devnet')return {ok:false,reason:'network',network:config.value.network};
  let genesis:string;
  try{genesis=await rpc.getGenesisHash();}catch{return {ok:false,reason:'rpc_unavailable',step:'genesis'};}
  return genesis===DEVNET_GENESIS?{ok:true}:{ok:false,reason:'genesis'};
}

const feedIds=(feed:unknown[])=>new Set(feed.flatMap(entry=>entry&&typeof entry==='object'&&typeof (entry as {id?:unknown}).id==='string'?[(entry as {id:string}).id]:[]));

export async function tick(deps:HouseBotsDeps,reporter:Reporter):Promise<'ok'|'refuse'>{
  const {sessions,rpc,settings,log}=deps;
  const guarded=await guard(sessions.a,rpc);
  if(!guarded.ok){
    if(guarded.reason==='network'){log({event:'house_bots_refused',reason:'network',network:guarded.network});return 'refuse';}
    if(guarded.reason==='genesis'){log({event:'house_bots_refused',reason:'genesis'});return 'refuse';}
    reporter.once(`global:${guarded.reason}`,{event:'house_bots_unavailable',reason:guarded.reason,step:guarded.step});
    return 'ok';
  }
  const feed=await sessions.a.markets();
  if(!feed.ok){reporter.once('global:api_unavailable',{event:'house_bots_unavailable',reason:'api_unavailable',step:'markets'});return 'ok';}
  reporter.clear('global:');

  const plan=planBets(feed.value,{a:sessions.a.wallet,b:sessions.b.wallet},{amount:settings.amount,closeMarginMs:settings.closeMarginMs},deps.now(),
    (bot,marketId)=>reporter.isSettled(bot,marketId));
  for(const skip of plan.skips)reporter.once(`skip:${skip.marketId}:limit`,{event:'house_bot_skip',marketId:skip.marketId,title:skip.title,reason:skip.reason,detail:skip.detail});
  const markets=new Map<string,PlannedBet[]>();
  for(const bet of plan.bets)markets.set(bet.marketId,[...markets.get(bet.marketId)??[],bet]);
  for(const group of markets.values()){
    await Promise.all(group.filter(bet=>!reporter.isSettled(bet.bot,bet.marketId)).map(async bet=>{
      const outcome=await placeBet(sessions[bet.bot],rpc,bet,{minSolLamports:settings.minSolLamports,closeMarginMs:settings.closeMarginMs},deps.now);
      reporter.once(`${bet.bot}:${bet.marketId}:${outcome.kind==='failed'?outcome.reason:outcome.kind}`,
        {event:'house_bot_bet',bot:bet.bot,wallet:sessions[bet.bot].wallet,marketId:bet.marketId,title:bet.title,option:bet.option,amount:bet.amount.toString(),...outcome});
      if(outcome.kind!=='failed'||TERMINAL_FAILURES.has(outcome.reason))reporter.settle(bet.bot,bet.marketId);
    }));
  }
  reporter.forget(feedIds(feed.value));
  return 'ok';
}

/** Ticks until the signal aborts (0) or the guard refuses (78). Each tick starts after the previous one plus the interval. */
export async function runHouseBots(deps:HouseBotsDeps,signal:AbortSignal):Promise<number>{
  const reporter=new Reporter(deps.log),pollMs=Math.max(MIN_POLL_MS,deps.settings.pollMs);
  while(!signal.aborted){
    if(await tick(deps,reporter)==='refuse')return 78;
    if(signal.aborted)break;
    try{await deps.sleep(pollMs,signal);}catch(error){if(!signal.aborted)throw error;}
  }
  return 0;
}
