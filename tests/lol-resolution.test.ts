import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import type {Database} from '../src/cloud/database.js';
import {LolCreation} from '../src/cloud/lol-creation.js';
import {LolResolution,MAX_MARKET_AGE_MS,OFF_STREAM_GRACE_MS,decideLolMarket,voidReason} from '../src/cloud/lol-resolution.js';
import {reconcileTwitchMarkets,type ChainMarketState} from '../src/cloud/plot/twitch.js';
import {readMarkets} from '../src/markets/read.js';
import type {MarketProviders} from '../src/markets/registry.js';
import type {LolMatch} from '../src/lol/opgg-mcp.js';
import {OpggLiveGame} from '../src/lol/opgg-live.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const minute=60_000,base=Date.parse('2026-12-04T16:07:10Z');
const at=(minutes:number,from=base)=>new Date(from+minutes*minute);
const game=(id:string,startedAt:Date,extra:Partial<LolMatch>={}):LolMatch=>({id,startedAt,lengthSeconds:1800,endedAt:new Date(startedAt.getTime()+30*minute),gameType:'SOLORANKED',result:'WIN',champion:'Viego',kills:16,deaths:4,assists:9,...extra});
const account=(name:string)=>({riotId:`${name}#EUW`,region:'EUW' as const});
type Market=Parameters<typeof decideLolMarket>[0];
const market=(extra:Partial<Market>={}):Market=>({broadcaster:'1',prediction:'p',accounts:[account('Jankos')],opened_at:at(0),closes_at:at(1),timeout_at:at(1441),metric:'win',threshold:null,known_games:[],live_game:null,...extra});

test('resolves every metric from the first ranked game',()=>{
 const history=[[game('later',at(60),{result:'LOSE',kills:0}),game('first',at(2)),game('aram',at(1.5),{gameType:'ARAM',result:'LOSE'}),game('old',at(-60))]];
 const winner=(extra:Partial<Market>)=>decideLolMarket(market(extra),history,at(100))?.winner;
 assert.equal(winner({}),'0');
 assert.equal(winner({metric:'assists',threshold:'8.5'}),'0');
 assert.equal(winner({metric:'assists',threshold:'9.5'}),'1');
 assert.equal(winner({metric:'kills',threshold:'15.5'}),'0');
 assert.equal(winner({metric:'deaths',threshold:'4.5'}),'1');
 assert.equal(decideLolMarket(market(),history,at(100))?.evidence.match.id,'first');
});
test('voids every metric on a remake and waits when there is no result yet',()=>{
 const remake=[[game('remake',at(2),{lengthSeconds:200})]];
 assert.deepEqual([decideLolMarket(market({metric:'kills',threshold:'2.5'}),remake,at(100))].map(d=>[d?.phase,d?.winner]),[['canceled',null]]);
 assert.equal(decideLolMarket(market(),[[]],at(100)),undefined);
});
test('stays pending when the history cannot identify the first game',()=>{
 const two=market({accounts:[account('Jankos'),account('Smurf')]});
 assert.equal(decideLolMarket(two,[[game('a',at(2))]],at(100)),undefined,'one account is missing');
 assert.equal(decideLolMarket(two,[[game('a',at(2))],[game('a',at(2))]],at(100)),undefined,'both accounts played the same game');
 assert.equal(decideLolMarket(market(),[Array.from({length:20},(_,i)=>game(`g${i}`,at(5+i*40)))],at(1000)),undefined,'the page may hide an earlier game');
 const decision=decideLolMarket(two,[[game('b',at(50))],[game('a',at(2),{result:'LOSE'})]],at(100));
 assert.equal(decision?.winner,'1');assert.equal(decision?.evidence.account.riotId,'Smurf#EUW');
});

test('two games back to back: waits for the one seen live even if the next is indexed first',()=>{
 const live_game={id:'first',riotId:'Jankos#EUW',startedAt:at(2).toISOString()};
 const second=game('second',at(34),{result:'LOSE'}),first=game('first',at(2));
 assert.equal(decideLolMarket(market({live_game}),[[second]],at(100)),undefined);
 const decision=decideLolMarket(market({live_game}),[[second,first]],at(100));
 assert.equal(decision?.winner,'0');assert.equal(decision?.evidence.match.id,'first');
 // The worker missed the first game live and only saw the second: the first one still decides.
 assert.equal(decideLolMarket(market({live_game:{...live_game,id:'second'}}),[[second,first]],at(100))?.evidence.match.id,'first');
});
test('a game already in the history when the market opened never counts',()=>{
 assert.equal(decideLolMarket(market({known_games:['known']}),[[game('real',at(40),{result:'LOSE'}),game('known',at(2))]],at(100))?.evidence.match.id,'real');
});

const run=async()=>true;
const onStream={info:async()=>({login:'jankos',id:'42',live:true,gameId:'21779'})};
const offline={status:async()=>({inGame:false as const,fetchedAt:new Date()})};
const rowsOf=async(d:Database)=>(await d.query('SELECT m.title,m.phase,m.winner,m.source,r.metric,r.threshold,r.evidence FROM plot_private.plot_twitch_markets m LEFT JOIN plot_private.lol_market_resolution r USING(namespace,broadcaster,prediction) WHERE m.namespace=$1 ORDER BY r.metric',[d.namespace])).rows;
/** Moves the markets into the past so their close has gone by. */
const age=async(d:Database)=>{
 await d.query("UPDATE plot_private.plot_twitch_markets SET closes_at=closes_at-interval '1 hour',timeout_at=timeout_at-interval '1 hour',created_at=created_at-interval '1 hour' WHERE namespace=$1",[d.namespace]);
 await d.query("UPDATE plot_private.lol_market_resolution SET opened_at=opened_at-interval '1 hour' WHERE namespace=$1",[d.namespace]);
};
async function openMarkets(d:Database){
 await d.query('INSERT INTO plot_private.lol_market_creation(namespace,channel,settings,twitch_id,display_name) VALUES($1,$2,$3::jsonb,$4,$5)',[d.namespace,'jankos',JSON.stringify({accounts:[account('Jankos')],autoOpen:true,durationSeconds:60}),'42','Jankos']);
 const past=[1,2,3].map(i=>game(`past${i}`,at(-i*60,Date.now()),{kills:5,deaths:5,assists:8}));
 const creation=new LolCreation(d,{
  live:{status:async()=>({inGame:false,fetchedAt:new Date()})},history:{recentMatches:async()=>past},
  stream:{info:async()=>({login:'jankos',id:'42',displayName:'Jankos',live:true,gameId:'21779'})},
 } as unknown as ConstructorParameters<typeof LolCreation>[1],undefined,'11111111111111111111111111111112');
 const result=await creation.create('jankos',true);
 assert.equal(result.status,'pending_chain');
 return past;
}

test('worker resolves created LoL markets through to the chain once',sqlOptions,()=>withDatabase(async d=>{
 const past=await openMarkets(d);await age(d);
 let calls=0;const played=game('next',at(-58,Date.now()));
 const history={recentMatches:async()=>{calls++;return [played,...past.map(m=>({...m,startedAt:new Date(m.startedAt.getTime()-120*minute)}))];}};
 const resolver=new LolResolution(d,history,offline,onStream);
 await resolver.tick(run);await resolver.tick(run);
 assert.equal(calls,1,'four markets share one query and the next cycle is throttled');
 const rows=await rowsOf(d);
 assert.deepEqual(rows.map(r=>[r.metric,r.threshold,r.phase,r.winner,r.source]),[['assists','8.5','resolved','0','lol'],['deaths','5.5','resolved','1','lol'],['kills','5.5','resolved','0','lol'],['win',null,'resolved','0','lol']]);
 assert.equal(rows[0].evidence.match.id,'next');
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;
 const url=`https://op.gg/lol/summoners/euw/Jankos-EUW/matches/next/${played.endedAt.getTime()}`;
 for(const shown of await readMarkets(d,providers))assert.deepEqual(shown.match,{url,champion:'Viego',result:'WIN',kills:16,deaths:4,assists:9,startedAt:played.startedAt.toISOString()});
 const states=new Map<string,ChainMarketState>(),sent:string[]=[];
 const chain={
  read:async(_:string,p:string):Promise<ChainMarketState>=>states.get(p)??{phase:'open',pool:10n},
  lock:async(_:string,p:string)=>{states.set(p,{phase:'locked',pool:10n});},
  cancel:async()=>{throw new Error('unexpected cancel');},
  resolve:async(_:string,p:string,winner:string)=>{sent.push(winner);states.set(p,{phase:'resolved',winner});},
 };
 for(let i=0;i<3;i++)await reconcileTwitchMarkets(d.pool,d.namespace,chain);
 assert.deepEqual(sent.sort(),['0','0','0','1']);
}));
test('worker keeps markets pending when OP.GG fails and never overrides a manual result',sqlOptions,()=>withDatabase(async d=>{
 await openMarkets(d);await age(d);
 await new LolResolution(d,{recentMatches:async()=>{throw new Error('down');}},offline,onStream).tick(run);
 assert.ok((await rowsOf(d)).every(r=>r.phase==='open'&&r.evidence===null));
 await d.query("UPDATE plot_private.plot_twitch_markets SET phase='resolved',winner='1',source='streamer' WHERE namespace=$1",[d.namespace]);
 await new LolResolution(d,{recentMatches:async()=>[game('next',at(-58,Date.now()))]},offline,onStream).tick(run);
 assert.ok((await rowsOf(d)).every(r=>r.winner==='1'&&r.source==='streamer'));
}));
test('worker records the live game while bets are open and resolves with that id',sqlOptions,()=>withDatabase(async d=>{
 await openMarkets(d);
 const stored=async()=>(await d.query('SELECT known_games,live_game FROM plot_private.lol_market_resolution WHERE namespace=$1',[d.namespace])).rows;
 assert.ok((await stored()).every(r=>r.known_games.join()==='past1,past2,past3'&&r.live_game===null));
 const started=new Date(Date.now()+1000);let matches:LolMatch[]=[],liveCalls=0;
 const history={recentMatches:async()=>matches};
 const live=(gameType:string)=>({status:async()=>{liveCalls++;return {inGame:true as const,fetchedAt:new Date(),game:{id:'live',startedAt:started,gameType,map:'',participants:[]}};}});
 await new LolResolution(d,history,live('ARAM'),onStream).tick(run);
 assert.ok((await stored()).every(r=>r.live_game===null),'only ranked games count');
 await new LolResolution(d,history,live('SOLORANKED'),onStream).tick(run);
 assert.equal(liveCalls,2,'four markets share one live check');
 assert.ok((await stored()).every(r=>r.live_game.id==='live'&&r.live_game.riotId==='Jankos#EUW'));
 await age(d);
 const first=game('live',new Date(started.getTime()-60*minute)),second=game('second',new Date(started.getTime()-25*minute),{result:'LOSE',kills:0});
 matches=[second];await new LolResolution(d,history,offline,onStream).tick(run);
 assert.ok((await rowsOf(d)).every(r=>r.phase==='open'),'the second game never replaces the recorded one');
 matches=[second,first];await new LolResolution(d,history,{status:async()=>{throw new Error('blocked');}},onStream).tick(run);
 assert.ok((await rowsOf(d)).every(r=>r.phase==='resolved'&&r.evidence.match.id==='live'));
}));
test('voids at the age limit, or after a sustained stream end when no game was seen',()=>{
 const after=(ms:number)=>new Date(at(0).getTime()+ms),idle={opened_at:at(0),live_game:null,off_stream_since:null},seen={id:'g',riotId:'Jankos#EUW',startedAt:at(2).toISOString()};
 assert.equal(voidReason(idle,after(MAX_MARKET_AGE_MS-1)),undefined);
 assert.equal(voidReason({...idle,live_game:seen},after(MAX_MARKET_AGE_MS)),'max_age');
 const left={...idle,off_stream_since:at(10)},limit=10*minute+OFF_STREAM_GRACE_MS;
 assert.equal(voidReason(left,after(limit-1)),undefined);
 assert.equal(voidReason(left,after(limit)),'off_stream');
 assert.equal(voidReason({...left,live_game:seen},after(limit)),undefined);
});
test('worker tracks the stream after opening and refunds when it ends without a game',sqlOptions,()=>withDatabase(async d=>{
 await openMarkets(d);await age(d);
 const since=async()=>(await d.query('SELECT off_stream_since AS t FROM plot_private.lol_market_resolution WHERE namespace=$1',[d.namespace])).rows.map(r=>r.t as Date|null);
 const rewind=()=>d.query("UPDATE plot_private.lol_market_resolution SET off_stream_since=off_stream_since-interval '31 minutes' WHERE namespace=$1",[d.namespace]);
 const tick=(info:()=>Promise<object>,matches:LolMatch[]=[])=>new LolResolution(d,{recentMatches:async()=>matches},offline,{info} as unknown as ConstructorParameters<typeof LolResolution>[3]).tick(run);
 const phases=async()=>[...new Set((await rowsOf(d)).map(r=>r.phase))].join();
 const ended=async()=>({id:'42',live:false}),otherGame=async()=>({id:'42',live:true,gameId:'509658'});
 await tick(otherGame);assert.ok((await since()).every(Boolean),'another category counts as not streaming LoL');
 await rewind();await tick(onStream.info);assert.ok((await since()).every(t=>t===null),'coming back clears it');
 await tick(ended);const first=await since();
 await tick(async()=>{throw new Error('twitch down');});assert.deepEqual(await since(),first);
 await tick(async()=>({id:'other',live:false}));assert.deepEqual(await since(),first,'a renamed channel is not this streamer');
 assert.equal(await phases(),'open');
 await rewind();await tick(ended);
 const rows=await rowsOf(d);assert.ok(rows.every(r=>r.phase==='canceled'&&r.winner===null&&r.evidence.reason==='off_stream'));
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;
 assert.ok((await readMarkets(d,providers)).every(m=>m.match===null));
}));
test('the age limit refunds even if OP.GG is down, but an available result still wins',sqlOptions,async()=>{
 for(const [history,phase] of [[async()=>{throw new Error('down');},'canceled'],[async()=>[game('next',at(-178,Date.now()))],'resolved']] as const)await withDatabase(async d=>{
  await openMarkets(d);await age(d);await age(d);await age(d);
  await new LolResolution(d,{recentMatches:history},offline,onStream).tick(run);
  assert.ok((await rowsOf(d)).every(r=>r.phase===phase));
 });
});
test('resolves markets by the existing rules while the OP.GG breaker is open',sqlOptions,()=>withDatabase(async d=>{
 await openMarkets(d);await age(d);
 let calls=0;
 const live=new OpggLiveGame(async()=>{calls++;throw new Error('opgg down');},{failureThreshold:2,cooldownMs:30_000,retryDelayMs:0,sleep:async()=>{},now:()=>1_000_000});
 await assert.rejects(live.status({gameName:'Jankos',tagLine:'EUW'},'EUW'),/opgg down/);
 assert.equal(calls,2);
 const played=game('next',at(-58,Date.now()));
 await new LolResolution(d,{recentMatches:async()=>[played]},live,onStream).tick(run);
 assert.equal(calls,2,'an open breaker never reaches OP.GG');
 assert.deepEqual((await rowsOf(d)).map(r=>[r.metric,r.phase,r.winner]),[['assists','resolved','0'],['deaths','resolved','1'],['kills','resolved','0'],['win','resolved','0']]);
}));
test('the age limit still cancels while the OP.GG breaker is open',sqlOptions,()=>withDatabase(async d=>{
 await openMarkets(d);await age(d);await age(d);await age(d);
 let calls=0;
 const live=new OpggLiveGame(async()=>{calls++;throw new Error('opgg down');},{failureThreshold:2,cooldownMs:30_000,retryDelayMs:0,sleep:async()=>{},now:()=>1_000_000});
 await assert.rejects(live.status({gameName:'Jankos',tagLine:'EUW'},'EUW'),/opgg down/);
 assert.equal(calls,2);
 await new LolResolution(d,{recentMatches:async()=>{throw new Error('down');}},live,onStream).tick(run);
 assert.equal(calls,2,'an open breaker never reaches OP.GG');
 assert.ok((await rowsOf(d)).every(r=>r.phase==='canceled'&&r.evidence.reason==='max_age'));
}));
test('live tracking resumes after the breaker half-opens and OP.GG answers again',sqlOptions,()=>withDatabase(async d=>{
 await openMarkets(d);
 const started=new Date(Date.now()+1000);
 let now=1_000_000,calls=0,healthy=false;
 const html=(data:object)=>`<script>self.__next_f.push([1,${JSON.stringify(JSON.stringify({initialResult:{data,fetchedAt:Date.now()}}))}])</script>`;
 const live=new OpggLiveGame(async()=>{
  calls++;
  if(!healthy)throw new Error('opgg down');
  return new Response(html({
   game_id:'live',created_at:started.toISOString(),game_map:'Mapa',game_type:{game_type:'SOLORANKED'},
   teamsData:{blue:{participants:[{game_name:'Jankos',tagline:'EUW',champion_name:'Viego',team_key:'blue'}]}},
  }),{status:200,headers:{'content-type':'text/html'}});
 },{failureThreshold:2,cooldownMs:30_000,retryDelayMs:0,sleep:async()=>{},now:()=>now});
 await assert.rejects(live.status({gameName:'Jankos',tagLine:'EUW'},'EUW'),/opgg down/);
 assert.equal(calls,2);
 const history={recentMatches:async()=>[]};
 const stored=async()=>(await d.query('SELECT live_game FROM plot_private.lol_market_resolution WHERE namespace=$1',[d.namespace])).rows;
 await new LolResolution(d,history,live,onStream).tick(run);
 assert.equal(calls,2,'the open breaker fails fast without calling OP.GG');
 assert.ok((await stored()).every(r=>r.live_game===null));
 now+=30_000;healthy=true;
 await new LolResolution(d,history,live,onStream).tick(run);
 assert.equal(calls,3,'the half-open probe reaches OP.GG again');
 assert.ok((await stored()).every(r=>r.live_game.id==='live'&&r.live_game.riotId==='Jankos#EUW'));
}));
test('migration recovers markets created before automatic resolution',sqlOptions,()=>withDatabase(async d=>{
 await openMarkets(d);
 const before=(await rowsOf(d)).map(r=>[r.title,r.metric,r.threshold]);
 await d.query('DELETE FROM plot_private.lol_market_resolution WHERE namespace=$1',[d.namespace]);
 // A streamer's own market must not be picked up.
 await d.query("INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels) VALUES($1,'42','own','w','[\"0\",\"1\"]',now()+interval '1 minute',now()+interval '1 day','Will Jankos win?','{\"0\":\"Win\",\"1\":\"Lose\"}')",[d.namespace]);
 await d.query(readFileSync('migrations/017-lol-resolution.sql','utf8'));
 const after=(await rowsOf(d)).filter(r=>r.metric).map(r=>[r.title,r.metric,r.threshold]);
 assert.equal(after.length,4);assert.deepEqual(after,before);
}));
