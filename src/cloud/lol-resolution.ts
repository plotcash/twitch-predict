import {DEFAULT_QUEUES,decideNextGame} from '../lol/next-game.js';
import {OpggLiveGame,matchUrl} from '../lol/opgg-live.js';
import {OpggMcpClient,parseRiotId,type LolMatch,type LolRegion} from '../lol/opgg-mcp.js';
import type {Database} from './database.js';

type Account={riotId:string;region:LolRegion};
type LiveGame={id:string;riotId:string;startedAt:string};
type Metric='win'|'kills'|'deaths'|'assists';
type Market={broadcaster:string;prediction:string;accounts:Account[];opened_at:Date;closes_at:Date;timeout_at:Date;metric:Metric;threshold:string|null;known_games:string[];live_game:LiveGame|null};
type History=Pick<OpggMcpClient,'recentMatches'>;
type Live=Pick<OpggLiveGame,'status'>;
const ranked=(queue:string)=>DEFAULT_QUEUES.some(name=>name===queue);
/** Results arrive minutes after a game ends, so polling OP.GG on every worker cycle would only add load. */
const POLL_MS=60_000;

/** Never infer a result from a partial history or a match involving multiple tracked accounts. */
export function decideLolMarket(market:Market,histories:LolMatch[][],now:Date){
 if(histories.length!==market.accounts.length||histories.some(matches=>matches.length>=20&&matches.every(m=>m.startedAt>market.opened_at)))return;
 const matches=histories.flatMap((history,index)=>history.map(match=>({match,index})))
  .filter(({match})=>match.startedAt>=market.opened_at&&ranked(match.gameType)&&!market.known_games.includes(match.id))
  .sort((a,b)=>a.match.startedAt.getTime()-b.match.startedAt.getTime());
 if(!matches.length)return;
 // A later game can be indexed before the one seen live: wait for that exact game instead of using its neighbour.
 if(market.live_game&&!matches.some(({match})=>match.id===market.live_game!.id))return;
 const first=matches[0];
 if(matches.some(other=>other!==first&&(other.match.id===first.match.id||other.match.startedAt.getTime()===first.match.startedAt.getTime())))return;
 const decision=decideNextGame({openedAt:market.opened_at,closesAt:market.closes_at,startBy:market.timeout_at},[first.match],now);
 if(decision.status==='pending')return;
 const evidence={liveGame:market.live_game,account:market.accounts[first.index],match:first.match,reason:decision.status==='void'?decision.reason:'result'};
 if(decision.status==='void')return {phase:'canceled' as const,winner:null,evidence};
 if(market.metric==='win')return {phase:'resolved' as const,winner:decision.outcome==='win'?'0':'1',evidence};
 const threshold=Number(market.threshold),value=first.match[market.metric];
 if(market.threshold===null||!Number.isFinite(threshold)||!Number.isInteger(value)||value<0)return;
 return {phase:'resolved' as const,winner:value>threshold?'0':'1',evidence};
}

type StoredEvidence={account:Account;match:Omit<LolMatch,'startedAt'|'endedAt'>&{startedAt:string;endedAt:string}};
/** What the public API shows about the game that decided a market. */
export function publicMatch({account,match}:StoredEvidence){
 const {champion,result,kills,deaths,assists,startedAt}=match;
 return {url:matchUrl(parseRiotId(account.riotId),account.region,{id:match.id,endedAt:new Date(match.endedAt)}),champion,result,kills,deaths,assists,startedAt};
}

export class LolResolution {
 private lastPoll=-Infinity;
 constructor(private readonly database:Database,private readonly history:History=new OpggMcpClient({clientApp:'plot-lol-resolver/1.0'}),private readonly live:Live=new OpggLiveGame()){}
 async tick(canRun:()=>Promise<boolean>){
  if(Date.now()-this.lastPoll<POLL_MS)return;
  this.lastPoll=Date.now();
  const {rows}=await this.database.query<Market>(`SELECT r.broadcaster,r.prediction,r.accounts,r.opened_at,r.metric,r.threshold,r.known_games,r.live_game,m.closes_at,m.timeout_at
   FROM plot_private.lol_market_resolution r JOIN plot_private.plot_twitch_markets m USING(namespace,broadcaster,prediction)
   WHERE r.namespace=$1 AND r.evidence IS NULL AND m.phase IN ('open','locked') AND m.chain_settled_at IS NULL
   AND m.timeout_at>now() ORDER BY m.closes_at`,[this.database.namespace]);
  // Markets of one streamer share their accounts, so each source is asked once per cycle.
  const live=new Map<string,Promise<LiveGame[]>>(),histories=new Map<string,Promise<LolMatch[][]>>();
  for(const market of rows){
   if(!await canRun())return;
   try{
    if(!market.live_game)await this.recordLiveGame(market,await once(live,market,()=>this.liveGames(market.accounts)));
    if(market.closes_at.getTime()>Date.now())continue;
    const decision=decideLolMarket(market,await once(histories,market,()=>Promise.all(market.accounts.map(a=>this.history.recentMatches(parseRiotId(a.riotId),a.region,20)))),new Date());
    if(decision&&await canRun())await this.save(market,decision);
   }catch{console.error('LoL resolution unavailable; market remains pending');}
  }
 }
 /** The live page is best effort: without it the market still resolves from the history order. */
 private async liveGames(accounts:Account[]){
  const seen=await Promise.all(accounts.map(async({riotId,region}):Promise<LiveGame[]>=>{
   try{
    const status=await this.live.status(parseRiotId(riotId),region);
    return status.inGame&&ranked(status.game.gameType)?[{id:status.game.id,riotId,startedAt:status.game.startedAt.toISOString()}]:[];
   }catch{return [];}
  }));
  return seen.flat().sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt));
 }
 private async recordLiveGame(market:Market,games:LiveGame[]){
  const game=games.find(({id,startedAt})=>Date.parse(startedAt)>=market.opened_at.getTime()&&!market.known_games.includes(id));
  if(!game)return;
  await this.database.query('UPDATE plot_private.lol_market_resolution SET live_game=$4::jsonb WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND live_game IS NULL',
   [this.database.namespace,market.broadcaster,market.prediction,JSON.stringify(game)]);
  market.live_game=game;
 }
 private save(market:Market,decision:NonNullable<ReturnType<typeof decideLolMarket>>){
  return this.database.transaction(async()=>{
   const updated=await this.database.query(`UPDATE plot_private.plot_twitch_markets SET phase=$4,winner=$5,source='lol'
    WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND phase IN ('open','locked') AND chain_settled_at IS NULL AND timeout_at>now() RETURNING prediction`,
   [this.database.namespace,market.broadcaster,market.prediction,decision.phase,decision.winner]);
   if(updated.rowCount)await this.database.query('UPDATE plot_private.lol_market_resolution SET evidence=$4::jsonb WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',
    [this.database.namespace,market.broadcaster,market.prediction,JSON.stringify(decision.evidence)]);
  });
 }
}
function once<T>(cache:Map<string,Promise<T>>,market:Market,load:()=>Promise<T>){
 const key=JSON.stringify(market.accounts),pending=cache.get(key)??load();
 cache.set(key,pending);
 return pending;
}
