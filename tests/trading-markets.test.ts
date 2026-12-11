import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import type {Database} from '../src/cloud/database.js';
import {reconcileTwitchMarkets,type ChainMarketState} from '../src/cloud/plot/twitch.js';
import {TradingChannels,DEFAULT_TRADING_SETTINGS,type TradingCandidate} from '../src/cloud/trading-channels.js';
import {TradingCreation,momentumTrigger,observationWindow,planTradingMarket,tradingWorkers,type SeriesPoint,type TradingCreationSources} from '../src/cloud/trading-creation.js';
import {DATA_DELAY_MS,DATA_UNAVAILABLE_GRACE_MS,MIN_SOURCE_FAILURES,MISSING_POINT_GRACE_MS,REFERENCE_RETRY_MS,TradingResolution,decideTradingMarket,fetchWindowSeries,publicTrading,referenceOf,windowRequest,type TradingMarketRule,type TradingSeries} from '../src/cloud/trading-resolution.js';
import {readMarkets} from '../src/markets/read.js';
import type {MarketProviders} from '../src/markets/registry.js';
import {pickConfirmedPool} from '../src/trading/stats.js';
import type {PoolStats,TradingAsset} from '../src/trading/types.js';
import {CoinGeckoClient} from '../src/coingecko/client.js';
import {coingeckoConfig} from '../src/coingecko/config.js';
import {tradingBudget} from '../src/cloud/trading-budget.js';
import type {QuotaPort} from '../src/coingecko/client.js';
import {quotaPort} from '../src/cloud/trading-resolution.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';
import {FIVE,MINUTE,seriesCoinGecko,seriesFetch} from './fixtures/trading-series.js';
import {ORCA_SOL_USDC,SOL_MINT,fixtureCoinGecko} from './fixtures/trading.js';

const SOL:TradingAsset={kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'};
const BONK:TradingAsset={kind:'solana_token',mint:'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',pool:'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',symbol:'Bonk',name:'Bonk'};
const T=Date.parse('2026-12-09T15:15:00Z');
const request={endpoint:'/coins/solana/market_chart/range',params:{vs_currency:'usd',from:'1',to:'2'}};
const rule=(extra:Partial<TradingMarketRule>={}):TradingMarketRule=>({asset:SOL,template:'direction',rule:'close_above_open',windowStart:T,windowEnd:T+15*MINUTE,closesAt:T-90_000,threshold:null,source:'coingecko_market_chart',sourceFailures:{count:0,since:null},...extra});
const series=(start:number|null,end:number|null,extra:Partial<TradingMarketRule>={}):TradingSeries=>{
 const r=rule(extra);
 return {ok:true,request,fetchedAt:'2026-12-09T15:40:00.000Z',points:[
  {at:r.windowStart-FIVE,price:1,source:'coingecko_market_chart'},
  ...(start===null?[]:[{at:r.windowStart,price:start,source:'coingecko_market_chart' as const}]),
  {at:r.windowStart+FIVE,price:999,source:'coingecko_market_chart'},
  ...(end===null?[]:[{at:r.windowEnd,price:end,source:'coingecko_market_chart' as const}]),
 ]};
};
const after=T+15*MINUTE+DATA_DELAY_MS.coingecko_market_chart;

test('the decision table: up is strictly greater, a move counts at its threshold, a missing point waits and then cancels',()=>{
 const decide=(start:number|null,end:number|null,extra:Partial<TradingMarketRule>={},now=after)=>decideTradingMarket(rule(extra),series(start,end,extra),now);
 const winner=(decision:ReturnType<typeof decide>)=>decision.phase==='resolved'?decision.winner:decision.phase;
 assert.equal(winner(decide(100,100.01)),'yes','up');
 assert.equal(winner(decide(100,99.99)),'no','down');
 assert.equal(winner(decide(100,100)),'no','equal is No');
 const below={rule:'close_below_open' as const,template:'momentum' as const};
 assert.deepEqual([winner(decide(100,99.99,below)),winner(decide(100,100,below)),winner(decide(100,100.01,below))],['yes','no','no']);
 const move={rule:'abs_change_at_least_threshold' as const,template:'move' as const,threshold:0.8};
 assert.equal(winner(decide(59.55,60.0264,move)),'yes','+0.8% exactly: |change| >= threshold');
 assert.equal(winner(decide(59.55,59.0736,move)),'yes','-0.8% exactly');
 assert.equal(winner(decide(100,100.79,move)),'no');
 assert.equal(winner(decide(100,98,move)),'yes');
 assert.deepEqual([winner(decide(125,126,move)),winner(decide(125,124,move))],['yes','yes'],'exactly 0.8% either way');
 // The rule takes the exact change: 0.2099996% is less than 0.21%, even though it reads 0.21 rounded.
 assert.equal(winner(decide(100,100.2099996,{...move,threshold:0.21})),'no');

 const resolved=decide(59.55,60.0264,move);
 assert.equal(resolved.phase,'resolved');
 if(resolved.phase==='resolved'){
  assert.deepEqual(resolved.evidence.points.map(point=>[new Date(point.at).toISOString(),point.price]),[['2026-12-09T15:15:00.000Z',59.55],['2026-12-09T15:30:00.000Z',60.0264]]);
  assert.deepEqual([resolved.evidence.changePct,resolved.evidence.thresholdPct,resolved.evidence.rule,resolved.evidence.source,resolved.evidence.side],[0.8,0.8,'abs_change_at_least_threshold','coingecko_market_chart','yes']);
  assert.deepEqual([resolved.evidence.request,resolved.evidence.fetchedAt],[request,'2026-12-09T15:40:00.000Z']);
 }

 // Missing data: the neighbouring points (999 at +5 min) are never used.
 assert.deepEqual(decide(100,null),{phase:'pending',reason:'data_delayed'});
 const missing=decide(null,101,{},T+15*MINUTE+MISSING_POINT_GRACE_MS);
 assert.equal(missing.phase,'canceled');
 if(missing.phase==='canceled')assert.deepEqual([missing.reason,missing.evidence.points.map(point=>point.price)],['missing_point',[101]]);
 assert.equal(decide(0,101,{},T+15*MINUTE+MISSING_POINT_GRACE_MS).phase,'canceled','a zero price is no price');
});

test('never decides before the window ends plus the data delay, and cancels a source that never answers',()=>{
 assert.deepEqual(decideTradingMarket(rule(),series(100,101),T+15*MINUTE-1),{phase:'pending',reason:'window_open'});
 assert.deepEqual(decideTradingMarket(rule(),series(100,101),after-1),{phase:'pending',reason:'data_delayed'});
 assert.equal(decideTradingMarket(rule(),series(100,101),after).phase,'resolved');
 assert.deepEqual(decideTradingMarket(rule({source:'onchain_pool_ohlcv',asset:BONK}),series(100,101),T+15*MINUTE+DATA_DELAY_MS.onchain_pool_ohlcv-1),{phase:'pending',reason:'data_delayed'});
 const pending={phase:'pending',reason:'data_delayed'};
 const down:TradingSeries={ok:false,reason:'upstream',request,counts:true};
 const since=after+3*60*MINUTE;
 // Measured from the first failure, never from the window end, and never on one failure.
 assert.deepEqual(decideTradingMarket(rule({sourceFailures:{count:1,since}}),down,since),pending,'one failure, hours after the window');
 assert.deepEqual(decideTradingMarket(rule({sourceFailures:{count:MIN_SOURCE_FAILURES,since}}),down,since+DATA_UNAVAILABLE_GRACE_MS-1),pending);
 assert.deepEqual(decideTradingMarket(rule({sourceFailures:{count:MIN_SOURCE_FAILURES-1,since}}),down,since+5*DATA_UNAVAILABLE_GRACE_MS),pending,'too few failures');
 const gone=decideTradingMarket(rule({sourceFailures:{count:MIN_SOURCE_FAILURES,since}}),down,since+DATA_UNAVAILABLE_GRACE_MS);
 assert.equal(gone.phase==='canceled'&&gone.reason,'data_unavailable');
 if(gone.phase==='canceled')assert.deepEqual([gone.evidence.sourceError,gone.evidence.sourceFailures],['upstream',{count:MIN_SOURCE_FAILURES,since:new Date(since).toISOString()}]);
 // A rate limit (CoinGecko's or the client's own) never cancels.
 const limited:TradingSeries={ok:false,reason:'rate_limited',request,counts:false};
 assert.deepEqual(decideTradingMarket(rule({sourceFailures:{count:50,since}}),limited,since+10*DATA_UNAVAILABLE_GRACE_MS),pending);
 // A window that starts while bets are still open can never be fair.
 const early=decideTradingMarket(rule({closesAt:T}),series(100,101),after);
 assert.equal(early.phase==='canceled'&&early.reason,'invalid_window');
});

test('the window starts on a multiple of 5 minutes UTC at least a minute after bets close',()=>{
 const at=(time:string)=>Date.parse(`2026-12-09T${time}Z`),iso=(ms:number)=>new Date(ms).toISOString().slice(11,19);
 assert.deepEqual([observationWindow(at('15:12:00'),15)].map(w=>[iso(w.start),iso(w.end)]),[['15:15:00','15:30:00']]);
 assert.equal(iso(observationWindow(at('15:14:00'),15).start),'15:15:00');
 assert.equal(iso(observationWindow(at('15:14:01'),30).start),'15:20:00');
 assert.equal(iso(observationWindow(at('15:15:00'),60).end),'16:20:00');
});

const day=(price:(i:number)=>number,now:number,volume?:(i:number)=>number):SeriesPoint[]=>Array.from({length:287},(_,i)=>{
 const at=Math.floor(now/FIVE)*FIVE-(286-i)*FIVE;
 return {at,price:price(i),source:'coingecko_market_chart' as const,...(volume?{volume:volume(i)}:{})};
});

test('templates: direction and move take turns, move uses the median 24 h move, momentum fires on a spike',()=>{
 const now=Date.parse('2026-12-09T15:12:30Z');
 // Alternating +1% / -1% every 5 minutes: every 15-minute window moves about 1%.
 const zigzag=day(i=>(i%2?101:100),now);
 const plan=(extra:Partial<Parameters<typeof planTradingMarket>[0]>={})=>planTradingMarket({asset:SOL,templates:['direction','move'],windowMinutes:15,betSeconds:180,series:zigzag,lastTemplate:null,now,momentumMultiple:3,...extra});
 const direction=plan();
 assert.ok(!('skip' in direction));
 assert.deepEqual([direction.template,direction.rule,direction.title,direction.options,direction.threshold],
  ['direction','close_above_open','Will SOL close above its 15:20 UTC price at 15:35 UTC?',['Yes, higher','No, same or lower'],null]);
 assert.deepEqual([direction.closesAt,direction.window.start],[now+180_000,Date.parse('2026-12-09T15:20:00Z')]);
 const move=plan({lastTemplate:'direction'});
 assert.ok(!('skip' in move));
 // Half the windows move +1% and half -0.990099%: the median is 0.995, rounded to 1.00.
 assert.equal(move.template,'move');assert.equal(move.threshold,1);
 assert.equal(move.title,'Will SOL move 1.00% or more (up or down) between 15:20 and 15:35 UTC?');
 assert.deepEqual(move.options,['Yes, 1.00% or more','No, less than 1.00%']);
 for(const option of [...move.options,...direction.options])assert.ok(option.length<=60);
 assert.equal((plan({lastTemplate:'move'}) as {template:string}).template,'direction');
 // Not enough history for a median: direction instead, or nothing when move is the only template.
 assert.equal((plan({lastTemplate:'direction',series:zigzag.slice(-10)}) as {template:string}).template,'direction');
 assert.deepEqual(plan({templates:['move'],series:zigzag.slice(-10)}),{skip:'no_move_stats'});
 assert.deepEqual(plan({templates:['momentum']}),{skip:'no_trigger'});

 const spike=day(i=>(i===286?103:i%2?100.1:100),now);
 const fired=momentumTrigger(spike,3,now);
 assert.deepEqual([fired?.changePct,fired?.direction,fired?.by,fired?.multiple,fired?.at],[2.897103,'up','change',3,spike.at(-1)!.at]);
 assert.ok(fired!.ratio>28&&fired!.ratio<30,String(fired?.ratio));
 const momentum=plan({templates:['direction','momentum'],series:spike});
 assert.ok(!('skip' in momentum));
 assert.deepEqual([momentum.template,momentum.rule,momentum.title],['momentum','close_above_open','SOL rose 2.90% in 5 min. Will it close above its 15:20 UTC price at 15:35 UTC?']);
 const drop=plan({templates:['momentum'],series:day(i=>(i===286?97:i%2?100.1:100),now)});
 assert.ok(!('skip' in drop));
 assert.deepEqual([drop.rule,drop.options],['close_below_open',['Yes, lower','No, same or higher']]);
 assert.equal(drop.title,'SOL fell 3.10% in 5 min. Will it close below its 15:20 UTC price at 15:35 UTC?');
 const quiet=day(i=>(i%2?100.1:100),now,i=>(i===286?50_000:10_000));
 const volume=momentumTrigger(quiet,3,now);
 assert.deepEqual([volume?.by,volume?.ratio],['volume',5]);
 const surge=plan({templates:['momentum'],series:quiet});
 assert.ok(!('skip' in surge));
 assert.equal(surge.title,'SOL fell 0.10% in 5 min on 5.0× its usual volume. Will it close below its 15:20 UTC price at 15:35 UTC?');
 assert.match((plan({asset:{...SOL,symbol:'  '}}) as {title:string}).title,/^Will the asset close above/);
 assert.equal(momentumTrigger(spike,3,now+20*MINUTE),null,'a stale last point never fires');
});

const pool=(address:string,price:number,extra:Partial<PoolStats>={}):PoolStats=>({address,name:'X / SOL',dex:'raydium',baseToken:'X',quoteToken:'SOL',priceUsd:price,createdAt:null,reserveInUsd:1e9,
 volumeUsd:{m5:0,h1:50_000,h24:0},transactions:{m5:{buys:0,sells:0,buyers:0,sellers:0,uniqueTraders:0},h1:{buys:40,sells:40,buyers:20,sellers:20,uniqueTraders:30},h24:{buys:0,sells:0,buyers:0,sellers:0,uniqueTraders:0}},...extra});

test('an unlisted token is priced only by a pool another active pool confirms within 1%',()=>{
 assert.deepEqual(pickConfirmedPool([pool('a',1)]).ok,false);
 assert.equal(pickConfirmedPool([pool('a',1),pool('b',1.02,{dex:'orca'})]).ok,false,'2% apart');
 assert.equal(pickConfirmedPool([pool('a',1),pool('b',1.005)]).ok,false,'same DEX and quote: not independent');
 const picked=pickConfirmedPool([pool('a',1),pool('b',1.005,{dex:'orca',volumeUsd:{m5:0,h1:90_000,h24:0}}),pool('spam',1,{dex:'meteora',transactions:{...pool('x',1).transactions,h1:{buys:2,sells:2,buyers:2,sellers:2,uniqueTraders:2}}})]);
 assert.ok(picked.ok);
 assert.deepEqual([picked.pool.address,picked.confirmedBy,picked.rejected],['b','a',[{address:'spam',reason:'few_trades'}]]);
});

test('a token resolves with the close of the 1-minute candle that ends at each timestamp, for its own mint',async()=>{
 const {client,calls}=seriesCoinGecko({clock:()=>T+20*MINUTE,price:at=>(at-T)/MINUTE+100});
 const result=await fetchWindowSeries({coingecko:client},BONK,T,T+15*MINUTE);
 assert.ok(result.ok);
 const decision=decideTradingMarket(rule({asset:BONK,source:'onchain_pool_ohlcv'}),result,T+20*MINUTE);
 assert.ok(decision.phase==='resolved');
 assert.deepEqual(decision.evidence.points.map(point=>[point.at-T,point.price,point.source]),[[0,100,'onchain_pool_ohlcv'],[15*MINUTE,115,'onchain_pool_ohlcv']]);
 assert.equal(calls[0].searchParams.get('token'),BONK.mint);
 assert.deepEqual(decision.evidence.request.params,{aggregate:'1',before_timestamp:String((T+16*MINUTE)/1000),currency:'usd',limit:'25',token:BONK.mint});
 assert.ok(!JSON.stringify(decision.evidence).includes('CG-test'),'the key never shows up in the evidence');
 assert.deepEqual([decision.evidence.request.plan,decision.evidence.request.url?.split('?')[0]],['demo',`https://api.coingecko.com/api/v3/onchain/networks/solana/pools/${BONK.pool}/ohlcv/minute`]);
 // On the keyless public plan the candles come from GeckoTerminal, and the evidence says so.
 const open=seriesCoinGecko({clock:()=>T+20*MINUTE,price:at=>(at-T)/MINUTE+100,plan:'public'});
 const publicSeries=await fetchWindowSeries({coingecko:open.client},BONK,T,T+15*MINUTE);
 assert.ok(publicSeries.ok);
 assert.equal(publicSeries.request.plan,'public');
 assert.equal(publicSeries.request.url,open.calls[0].href);
 assert.ok(publicSeries.request.url!.startsWith(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${BONK.pool}/ohlcv/minute?`));
});

test('the reference price is the exact window-start point of the resolution series, never a neighbour',async()=>{
 const shownRequest={endpoint:request.endpoint,params:{vs_currency:'usd',from:'1',to:'2'}};
 assert.deepEqual(referenceOf(series(59.55,null),T,shownRequest),{at:T,price:59.55,source:'coingecko_market_chart',request:shownRequest,fetchedAt:'2026-12-09T15:40:00.000Z'});
 assert.equal(referenceOf(series(null,null),T,shownRequest),null,'a missing start point is never taken from a neighbour');
 assert.equal(referenceOf({ok:false,reason:'rate_limited',request,counts:false},T,shownRequest),null);
 assert.deepEqual(windowRequest(series(59.55,59.61)),shownRequest,'the published request carries no URL or plan of the shorter reference read');
 const {client}=seriesCoinGecko({clock:()=>T+3*MINUTE,price:at=>(at-T)/MINUTE+100});
 const token=referenceOf(await fetchWindowSeries({coingecko:client},BONK,T,T+15*MINUTE),T,{endpoint:'/onchain/networks/solana/pools/'+BONK.pool+'/ohlcv/minute',params:{}});
 assert.deepEqual([token?.at,token?.price,token?.source],[T,100,'onchain_pool_ohlcv']);
 assert.ok(!JSON.stringify(token).includes('CG-test'),'the key never shows up in the reference');
 const stored={asset:SOL,template:'direction' as const,rule:'close_above_open' as const,windowStart:new Date(T).toISOString(),windowEnd:new Date(T+15*MINUTE).toISOString(),thresholdPct:null,source:'coingecko_market_chart' as const};
 assert.equal(publicTrading({...stored,evidence:null}).reference,null);
 const earlier={at:T,price:59.5,source:'coingecko_market_chart' as const,request,fetchedAt:'2026-12-09T15:22:00.000Z'};
 assert.deepEqual(publicTrading({...stored,evidence:null,reference:earlier}).reference,earlier);
 assert.equal(publicTrading({...stored,evidence:null,reference:earlier},{trading:false}).reference,null,'with the flag off the stored reference is hidden even with no evidence');
 const decided=decideTradingMarket(rule(),series(59.55,59.61),after);
 assert.ok(decided.phase==='resolved');
 assert.deepEqual(publicTrading({...stored,evidence:decided.evidence,reference:earlier}).reference,{at:T,price:59.55,source:'coingecko_market_chart',request,fetchedAt:'2026-12-09T15:40:00.000Z'},'once decided, the evidence is the reference');
});

test('only a source that answered with an error counts as failing: never a 429, the local limit or a held-back call',async()=>{
 let reply:Response|undefined;
 const {client}=seriesCoinGecko({clock:()=>T+30*MINUTE,price:()=>100,fail:()=>reply});
 const counts=async()=>{const result=await fetchWindowSeries({coingecko:client},SOL,T,T+15*MINUTE);return result.ok?'ok':result.counts;};
 reply=new Response('{}',{status:500});
 assert.equal(await counts(),true,'a 5xx');
 reply=new Response('{}',{status:429,headers:{'retry-after':'30'}});
 assert.equal(await counts(),false,'a 429');
 assert.equal(await counts(),false,'held back while the 429 lasts');
 const limited=seriesCoinGecko({clock:()=>T+30*MINUTE,price:()=>100}).client;
 Object.assign(limited,{config:{...(limited as unknown as {config:object}).config,rpm:1}});
 assert.equal((await fetchWindowSeries({coingecko:limited},SOL,T,T+15*MINUTE)).ok,true);
 const local=await fetchWindowSeries({coingecko:limited},SOL,T+FIVE,T+20*MINUTE);
 assert.deepEqual([local.ok,!local.ok&&local.counts],[false,false],'the local limit');
});

test('with PLOT_TRADING_ENABLED off no trading loop starts',()=>{
 const database={namespace:'none'} as unknown as Database;
 const untouchable=new Proxy({},{get:()=>{throw new Error('CoinGecko must not be used');}}) as never;
 assert.deepEqual(tradingWorkers({},database,{providerId:'solana-devnet',coingecko:untouchable}),[]);
 assert.deepEqual(tradingWorkers({PLOT_TRADING_ENABLED:'1'},database,{providerId:'solana-devnet',coingecko:untouchable}),[]);
 assert.deepEqual(tradingWorkers({PLOT_TRADING_ENABLED:'true'},database,{providerId:'solana-devnet',coingecko:untouchable}).map(worker=>worker.name),['trading-creation-worker','trading-resolution-worker']);
});

const WALLET='11111111111111111111111111111112';
const live={info:async(login:string)=>({login,id:'123',displayName:'Streamer',live:true})};
const run=async()=>true;
const candidate=(asset:TradingAsset):TradingCandidate=>({ref:asset.kind==='coin'?{kind:'coin',coingeckoId:asset.coingeckoId}:{kind:'solana_token',mint:asset.mint},symbol:asset.symbol,name:asset.name,source:'coingecko',priceUsd:1,change24hPct:null,marketCapRank:null,liquidity:null,asset,unavailable:null});

async function tradingChannel(database:Database,asset:TradingAsset,settings:Partial<typeof DEFAULT_TRADING_SETTINGS>={}){
 const channels=new TradingChannels(database,{coingecko:{} as never,stream:live});
 const identity={login:'streamer',twitchId:'123',displayName:'Streamer'};
 await channels.setTradingAsset(identity,candidate(asset),'operator');
 const saved=await channels.configure(identity,{settings:{...DEFAULT_TRADING_SETTINGS,autoOpen:true,...settings},revision:1});
 return {channels,channel:saved};
}
const marketRows=async(database:Database)=>(await database.query(`SELECT m.prediction,m.title,m.outcome_labels,m.phase,m.winner,m.source,m.closes_at,m.operator_managed,m.wallet,r.template,r.rule,r.window_start,r.window_end,r.threshold,r.data_source,r.evidence,r.decided_at
 FROM plot_private.plot_twitch_markets m JOIN plot_private.trading_market_resolution r USING(namespace,broadcaster,prediction) WHERE m.namespace=$1 ORDER BY r.opened_at`,[database.namespace])).rows;

test('opening: one market per channel at a time, deterministic intent, cadence, and only while live',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const {client}=seriesCoinGecko({clock:()=>clock,price:at=>100+((at/FIVE)%2)});
 const opened=clock;
 const {channels,channel}=await tradingChannel(database,SOL,{cadenceMinutes:60});
 const creation=(stream:TradingCreationSources['stream']=live,wallet:string|undefined=WALLET)=>new TradingCreation(database,{channels,sources:{coingecko:client,stream},operatorWallet:wallet,providerId:'solana-devnet',now:()=>clock});

 assert.deepEqual(await creation(undefined,'').create(channel),{status:'operator_wallet_unavailable'});
 assert.deepEqual(await creation({info:async login=>({login,id:'123',live:false})}).create(channel),{status:'not_live'});
 assert.deepEqual(await creation({info:async login=>({login,id:'999',live:true})}).create(channel),{status:'twitch_channel_changed'});

 // Two workers racing for the same channel: one market.
 const [first,second]=await Promise.all([creation().create(channel),creation().create(channel)]);
 assert.deepEqual([first.status,second.status].sort(),['market_open','pending_chain']);
 let rows=await marketRows(database);
 assert.equal(rows.length,1);
 const [market]=rows;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE;
 assert.equal(market.prediction,'plot-'+createHash('sha256').update(JSON.stringify(['twitch:123',`trading:streamer:${windowStart}:direction`])).digest('hex'),'trading:<channel>:<window_start>:<template>');
 assert.deepEqual([market.template,market.rule,market.window_start.getTime(),market.window_end.getTime(),market.data_source,market.operator_managed,market.wallet,market.phase],
  ['direction','close_above_open',windowStart,windowStart+15*MINUTE,'coingecko_market_chart',true,WALLET,'open']);
 assert.ok(market.window_start.getTime()>market.closes_at.getTime());
 assert.deepEqual(market.outcome_labels,{0:'Yes, higher',1:'No, same or lower'});
 assert.equal((await creation().create(channel)).status,'market_open');
 const {rows:[rls]}=await database.query<{rls:boolean}>("SELECT relrowsecurity AS rls FROM pg_class WHERE oid='plot_private.trading_market_resolution'::regclass");
 assert.equal(rls.rls,true);

 // Resolve it; the next one waits for the cadence (60 min from the last opening) and takes the other template.
 clock=windowStart+15*MINUTE+DATA_DELAY_MS.coingecko_market_chart;
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock});
 assert.equal((await resolver.resolvePending(run)).length,1);
 assert.equal((await creation().create(channel)).status,'cadence');
 clock=opened+60*MINUTE-1;
 assert.equal((await creation().create(channel)).status,'cadence');
 clock=opened+60*MINUTE;
 assert.equal((await creation().create(channel)).status,'pending_chain');
 rows=await marketRows(database);
 assert.deepEqual(rows.map(row=>row.template),['direction','move']);
 assert.ok([0.99,1].includes(Number(rows[1].threshold)),'median |change| of 15-minute windows of a 1-point zigzag around 100');
 // The retry of the same window is the same market.
 await database.query('DELETE FROM plot_private.trading_market_resolution WHERE namespace=$1 AND prediction=$2',[database.namespace,rows[1].prediction]);
 assert.equal((await creation().create(channel)).status,'pending_chain');
 assert.deepEqual((await marketRows(database)).map(row=>row.prediction),rows.map(row=>row.prediction));
}));

test('resolution: never before the window ends, writes phase, winner, source and evidence once, and the API shows it',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client,calls}=seriesCoinGecko({clock:()=>clock,price:at=>(at===windowStart?59.55:at===windowEnd?59.61:59+((at/FIVE)%3)/10)});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction']});
 const {prediction}=await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock});
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;

 for(const at of [windowStart,windowEnd-1,windowEnd,windowEnd+DATA_DELAY_MS.coingecko_market_chart-1]){
  clock=at;calls.length=0;
  assert.deepEqual(await resolver.resolvePending(run),[]);
  assert.equal(calls.length,0,'no request before the data can be there');
 }
 const [open]=await readMarkets(database,providers,{kind:'broadcaster',id:'123'});
 assert.deepEqual(open.trading,{asset:SOL,template:'direction',rule:'close_above_open',windowStart:new Date(windowStart).toISOString(),windowEnd:new Date(windowEnd).toISOString(),thresholdPct:null,source:'coingecko_market_chart',evidence:null,reference:null});

 clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 const decided=await resolver.resolvePending(run);
 assert.equal(decided.length,1);
 const [row]=await marketRows(database);
 assert.deepEqual([row.prediction,row.phase,row.winner,row.source,row.decided_at.getTime()],[prediction,'resolved','0','trading',clock]);
 assert.deepEqual(row.evidence.points.map((point:{at:number;price:number})=>[point.at,point.price]),[[windowStart,59.55],[windowEnd,59.61]]);
 assert.equal(row.evidence.request.endpoint,'/coins/solana/market_chart/range');
 assert.deepEqual(row.evidence.request.params,{from:String((windowStart-FIVE)/1000),to:String((windowEnd+FIVE)/1000),vs_currency:'usd'});
 assert.equal(row.evidence.changePct,0.100756);
 assert.ok(!JSON.stringify(row.evidence).includes('CG-test'));
 const [shown]=await readMarkets(database,providers,{kind:'broadcaster',id:'123'});
 assert.deepEqual([shown.twitchStatus,shown.winnerId,shown.trading?.evidence?.side,shown.trading?.evidence?.points.length],['resolved','0','yes',2]);

 // Settles through the existing chain reconciliation, and a second pass changes nothing.
 assert.deepEqual(await resolver.resolvePending(run),[]);
 const states=new Map<string,ChainMarketState>(),sent:string[]=[];
 const chain={
  read:async(_:string,p:string):Promise<ChainMarketState>=>states.get(p)??{phase:'open',pool:10n},
  lock:async(_:string,p:string)=>{states.set(p,{phase:'locked',pool:10n});},
  cancel:async()=>{throw new Error('unexpected cancel');},
  resolve:async(_:string,p:string,winner:string)=>{sent.push(winner);states.set(p,{phase:'resolved',winner});},
 };
 for(let i=0;i<3;i++)await reconcileTwitchMarkets(database.pool,database.namespace,chain,clock);
 assert.deepEqual(sent,['0']);
}));

test('reference: the start price is stored once the source publishes it, during the window, and the API shows it',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const missing=new Set([windowStart]);
 const {client,calls}=seriesCoinGecko({clock:()=>clock,missing,price:at=>(at===windowStart?59.55:at===windowEnd?59.61:59+((at/FIVE)%3)/10)});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction']});
 await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock,coinGecko:client});
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;
 const shown=async()=>(await readMarkets(database,providers,{kind:'broadcaster',id:'123'}))[0].trading;

 for(const at of [windowStart-1,windowStart,windowStart+DATA_DELAY_MS.coingecko_market_chart-1]){
  clock=at;calls.length=0;
  assert.deepEqual(await resolver.recordReferences(),[]);
  assert.equal(calls.length,0,'no request before the start point can be published');
 }
 clock=windowStart+DATA_DELAY_MS.coingecko_market_chart;
 assert.deepEqual(await resolver.recordReferences(),[],'the start point is late: try again on the next pass');
 assert.equal(calls.length,1);
 assert.equal((await shown())?.reference,null);

 missing.clear();clock+=MINUTE;calls.length=0;
 const [recorded]=await resolver.recordReferences();
 assert.deepEqual([recorded.reference.at,recorded.reference.price,recorded.reference.source],[windowStart,59.55,'coingecko_market_chart']);
 const reference=(await shown())?.reference;
 assert.deepEqual([reference?.at,reference?.price,reference?.request.endpoint,reference?.request.params],[windowStart,59.55,'/coins/solana/market_chart/range',{from:String((windowStart-FIVE)/1000),to:String((windowEnd+FIVE)/1000),vs_currency:'usd'}]);
 assert.equal(reference?.request.url?.split('?')[0],'https://api.coingecko.com/api/v3/coins/solana/market_chart/range');
 assert.ok(!JSON.stringify(reference).includes('CG-test'),'the key never shows up');
 const [row]=await marketRows(database);
 assert.deepEqual([row.phase,row.evidence],['open',null],'reading the reference decides nothing');

 calls.length=0;clock+=MINUTE;
 assert.deepEqual(await resolver.recordReferences(),[]);
 assert.equal(calls.length,0,'stored once');

 clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 assert.equal((await resolver.resolvePending(run)).length,1);
 const decided=await shown();
 assert.deepEqual([decided?.reference?.price,decided?.reference?.fetchedAt],[59.55,decided?.evidence?.fetchedAt],'once decided, the reference comes from the evidence');
}));

test('an optional reference call never delays a due resolution, even when it is rate limited',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client,calls}=seriesCoinGecko({clock:()=>clock,price:at=>(at===windowStart?59.55:at===windowEnd?59.61:59+((at/FIVE)%3)/10)});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction']});
 await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 // The reference client is rate limited (its own 429): resolution must still go through on its own client.
 let blocked=false;
 const referenceClient=new CoinGeckoClient({config:coingeckoConfig({COINGECKO_API_KEY:'CG-test-secret-key-0123456789abcdef0123456789',COINGECKO_API_PLAN:'demo',COINGECKO_RPM:'1000'}),ttlMs:0,now:()=>clock,
  fetch:(async()=>blocked?new Response('{}',{status:429,headers:{'retry-after':'600'}}):new Response('{}',{status:500})) as typeof fetch});
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock,coinGecko:referenceClient});
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;

 clock=windowStart+DATA_DELAY_MS.coingecko_market_chart;
 calls.length=0;
 await resolver.tick(run);
 const openBefore=(await readMarkets(database,providers,{kind:'broadcaster',id:'123'}, {trading:true}))[0].trading;
 assert.equal(openBefore?.reference,null,'the rate-limited reference client records nothing');

 blocked=true;
 clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 const decisions=await resolver.resolvePending(run);
 assert.equal(decisions.length,1,'the due market resolves in this tick');
 assert.ok(calls.some(url=>url.pathname==='/api/v3/coins/solana/market_chart/range'),'the resolution asked its own client');
 const [row]=await marketRows(database);
 assert.deepEqual([row.phase,row.winner],['resolved','0']);
}));

test('a stored reference is hidden and never refetched with trading off, and the evidence survives',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client,calls}=seriesCoinGecko({clock:()=>clock,price:at=>(at===windowStart?59.55:at===windowEnd?59.61:59+((at/FIVE)%3)/10)});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction']});
 await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock,coinGecko:client});
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;
 const shown=async(trading:boolean)=>((await readMarkets(database,providers,{kind:'broadcaster',id:'123'},{trading}))[0]).trading;

 clock=windowStart+DATA_DELAY_MS.coingecko_market_chart;
 assert.equal((await resolver.recordReferences()).length,1);
 const on=await shown(true);
 assert.equal(on?.reference?.price,59.55);
 assert.equal((await shown(false))?.reference,null,'with the flag off the stored reference is not published');
 const [stored]=await marketRows(database);
 assert.ok(stored.phase==='open');

 // Turning the worker off (no tick at all) leaves the row alone and makes no request.
 calls.length=0;
 clock+=MINUTE;
 assert.equal((await shown(false))?.reference,null);
 assert.equal(calls.length,0,'the public read never asks the source');

 clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 assert.equal((await resolver.resolvePending(run)).length,1);
 const decidedOff=await shown(false);
 assert.ok(decidedOff?.evidence,'the historical evidence stays visible with the flag off');
 assert.equal(decidedOff?.reference,null,'with the flag off the reference is still hidden once decided');
 assert.equal(decidedOff?.evidence?.points.find(point=>point.at===windowStart)?.price,59.55,'the start price stays in the evidence');
 const decidedOn=await shown(true);
 assert.equal(decidedOn?.reference?.price,59.55,'once decided, the start price comes from the evidence');
}));

test('the reference and the evidence read the same window with the same request, and agree on the start point',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client,calls}=seriesCoinGecko({clock:()=>clock,price:at=>(at===windowStart?59.55:at===windowEnd?59.61:59+((at/FIVE)%3)/10)});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction']});
 await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock,coinGecko:client});
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;
 clock=windowStart+DATA_DELAY_MS.coingecko_market_chart;
 const reference=(await resolver.recordReferences())[0].reference;
 clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 assert.equal((await resolver.resolvePending(run)).length,1);
 const [shown]=await readMarkets(database,providers,{kind:'broadcaster',id:'123'});
 const evidence=shown.trading?.evidence;
 assert.ok(evidence);
 assert.deepEqual(reference.request,evidence.request,'the reference asks exactly what the resolution asks');
 assert.deepEqual(evidence.points.find(point=>point.at===windowStart),{at:reference.at,price:reference.price,source:reference.source});
 assert.deepEqual(shown.trading?.reference,{...evidence.points.find(point=>point.at===windowStart),request:evidence.request,fetchedAt:evidence.fetchedAt});
 assert.equal(reference.request.params.from,String((windowStart-FIVE)/1000));
 assert.equal(reference.request.params.to,String((windowEnd+FIVE)/1000));
 assert.ok(calls.some(url=>url.searchParams.get('to')===String((windowEnd+FIVE)/1000)),'the resolution asked the same range');
}));

test('resolution leaves a market someone already decided alone and cancels one whose point never shows up',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client}=seriesCoinGecko({clock:()=>clock,price:()=>100,missing:new Set([windowEnd])});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction'],cadenceMinutes:5});
 const creation=new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock});
 const {prediction}=await creation.create(channel);
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock});
 clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 assert.deepEqual(await resolver.resolvePending(run),[],'the end point may still arrive');
 clock=windowEnd+MISSING_POINT_GRACE_MS;
 const [canceled]=await resolver.resolvePending(run);
 assert.equal(canceled.decision.phase,'canceled');
 let [row]=await marketRows(database);
 assert.deepEqual([row.phase,row.winner,row.source,row.evidence.cancelReason,row.evidence.points.length],['canceled',null,'trading','missing_point',1]);

 // A market resolved by hand before the worker got to it is never overwritten.
 const next=await creation.create(channel);
 assert.equal(next.status,'pending_chain');
 await database.query("UPDATE plot_private.plot_twitch_markets SET phase='resolved',winner='1',source='streamer' WHERE namespace=$1 AND prediction=$2",[database.namespace,next.prediction]);
 clock+=2*60*MINUTE;
 assert.deepEqual(await resolver.resolvePending(run),[]);
 [,row]=await marketRows(database);
 assert.deepEqual([row.phase,row.winner,row.source,row.evidence],['resolved','1','streamer',null]);
 assert.notEqual(prediction,next.prediction);
}));

test('a saved token is checked again before each market: listed tokens and unconfirmed pools open nothing',sqlOptions,()=>withDatabase(async database=>{
 const clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const series=seriesCoinGecko({clock:()=>clock,price:at=>59.5+((at/FIVE)%2)/10}).client;
 const token:TradingAsset={kind:'solana_token',mint:SOL_MINT,pool:ORCA_SOL_USDC,symbol:'SOL',name:'Wrapped SOL'};
 const {channels,channel}=await tradingChannel(database,token,{templates:['direction']});
 const open=(options:Parameters<typeof fixtureCoinGecko>[0])=>{
  const recorded=fixtureCoinGecko(options).client;
  const coingecko={marketChartRange:series.marketChartRange.bind(series),poolOhlcvMinute:series.poolOhlcvMinute.bind(series),token:recorded.token.bind(recorded),tokenPools:recorded.tokenPools.bind(recorded),requestUrl:series.requestUrl.bind(series),plan:series.plan};
  return new TradingCreation(database,{channels,sources:{coingecko,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 };
 assert.deepEqual(await open({}),{status:'listed_token'},'CoinGecko lists the mint: its markets must use the coin');
 assert.deepEqual(await open({unlisted:true}),{status:'unsafe_reference_pool'});
 const created=await open({unlisted:true,secondPool:true});
 assert.equal(created.status,'pending_chain');
 const {rows:[row]}=await database.query("SELECT data_source,context FROM plot_private.trading_market_resolution WHERE namespace=$1",[database.namespace]);
 assert.equal(row.data_source,'onchain_pool_ohlcv');
 assert.equal(row.context.reference.pool,ORCA_SOL_USDC);
 assert.ok(row.context.reference.confirmed.includes(ORCA_SOL_USDC));
 assert.equal(row.context.series.request.params.token,SOL_MINT,'candles priced in the traded mint');
}));

test('a source that keeps failing cancels only after 5 failures over 2 hours from the first, and an answer starts the count over',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000,down=true;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client}=seriesCoinGecko({clock:()=>clock,price:()=>100,missing:new Set([windowEnd]),fail:()=>(down?new Response('{}',{status:503}):undefined)});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction']});
 down=false;
 await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 down=true;
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock});
 const failures=async()=>(await database.query('SELECT source_failures,first_source_failure_at,evidence FROM plot_private.trading_market_resolution WHERE namespace=$1',[database.namespace])).rows[0];
 const first=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 clock=first;
 assert.deepEqual(await resolver.resolvePending(run),[]);
 assert.deepEqual([(await failures()).source_failures,(await failures()).first_source_failure_at.getTime()],[1,first]);
 // The source answers (the end point is still missing): the count starts over.
 down=false;clock=first+MINUTE;
 assert.deepEqual(await resolver.resolvePending(run),[]);
 assert.deepEqual([(await failures()).source_failures,(await failures()).first_source_failure_at],[0,null]);
 down=true;
 const since=first+2*MINUTE;
 for(const at of [since,since+30*MINUTE,since+DATA_UNAVAILABLE_GRACE_MS+MINUTE,since+DATA_UNAVAILABLE_GRACE_MS+2*MINUTE]){
  clock=at;
  assert.deepEqual(await resolver.resolvePending(run),[],'two hours have passed, but only four failures');
 }
 clock=since+DATA_UNAVAILABLE_GRACE_MS+3*MINUTE;
 const [canceled]=await resolver.resolvePending(run);
 assert.equal(canceled.decision.phase==='canceled'&&canceled.decision.reason,'data_unavailable');
 const row=await failures();
 assert.deepEqual([row.source_failures,row.evidence.sourceFailures,row.evidence.request.plan],[MIN_SOURCE_FAILURES,{count:MIN_SOURCE_FAILURES,since:new Date(since).toISOString()},'demo']);
 assert.equal((await marketRows(database))[0].phase,'canceled');
}));

/** A provider shared by every client of one worker: 5 calls per rolling minute, then 429 with Retry-After. */
function sharedProvider(clock:()=>number, price:(at:number)=>number, limited:()=>boolean){
 const {fetchImpl}=seriesFetch({clock,price});
 const accepted:number[]=[],rejected:number[]=[];
 const fetch5=(async(input:string|URL|Request)=>{
  const now=clock();
  while(accepted.length&&accepted[0]<=now-MINUTE)accepted.shift();
  if(limited()||accepted.length>=5){
   rejected.push(now);
   return new Response(JSON.stringify({status:{error_message:'rate limited'}}),{status:429,headers:{'retry-after':'30'}});
  }
  accepted.push(now);
  return fetchImpl(input);
 }) as typeof fetch;
 let next:number|null=null;
 const fetchWithRefusal=(async(input:string|URL|Request)=>{
  if(next!==null){const status=next;next=null;rejected.push(clock());return new Response('{}',{status});}
  return fetch5(input);
 }) as typeof fetch;
 return {fetch:fetchWithRefusal,accepted,rejected,failNext:(status:number)=>{next=status;}};
}

const MAX_REFERENCE_QUEUE_TICKS=12;
const KEY='CG-test-secret-key-0123456789abcdef0123456789';
const client=(provider:{fetch:typeof fetch}, clock:()=>number, port:QuotaPort, kind:'resolve'|'main'|'optional')=>
 new CoinGeckoClient({config:coingeckoConfig({COINGECKO_API_KEY:KEY,COINGECKO_API_PLAN:'demo',COINGECKO_RPM:'1000'}),fetch:provider.fetch,ttlMs:0,now:clock,quota:[port],quotaKind:kind});

/** Every market of a channel due at `t=0`, each with its own asset so each needs its own resolution request. */
async function fiveDueMarkets(database:Database){
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client:fixture}=seriesCoinGecko({clock:()=>clock,price:()=>100});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction'],cadenceMinutes:5});
 await new TradingCreation(database,{channels,sources:{coingecko:fixture,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 const assets=[SOL,{kind:'coin',coingeckoId:'bitcoin',symbol:'BTC',name:'Bitcoin'},{kind:'coin',coingeckoId:'ethereum',symbol:'ETH',name:'Ethereum'},{kind:'coin',coingeckoId:'tether',symbol:'USDT',name:'Tether'},{kind:'coin',coingeckoId:'dogecoin',symbol:'DOGE',name:'Dogecoin'}] as const;
 const {rows}=await database.query<{broadcaster:string;prediction:string}>(`SELECT broadcaster,prediction FROM plot_private.trading_market_resolution WHERE namespace=$1`,[database.namespace]);
 for(let i=1;i<assets.length;i++){
  const broadcaster=String(200+i),prediction=`plot-due-${i}`;
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,title,outcomes,outcome_labels,phase,closes_at,timeout_at,wallet,operator_managed)
   VALUES($1,$2,$3,'sample',$$["0","1"]$$::jsonb,'{"0":"Yes","1":"No"}'::jsonb,'open',$4,$5,$6,true)`,
   [database.namespace,broadcaster,prediction,new Date(rows[0].prediction?windowStart-2*MINUTE:windowStart),new Date(windowEnd+86_400_000),WALLET]);
  await database.query(`INSERT INTO plot_private.trading_market_resolution(namespace,broadcaster,prediction,login,asset,template,rule,window_start,window_end,threshold,data_source,opened_at,reference_due_at)
   SELECT namespace,$2,$3,'other_streamer',$4::jsonb,template,rule,window_start,window_end,threshold,data_source,opened_at,reference_due_at FROM plot_private.trading_market_resolution WHERE namespace=$1 AND broadcaster=$5`,
   [database.namespace,broadcaster,prediction,JSON.stringify(assets[i]),rows[0].broadcaster]);
 }
 return {windowStart,windowEnd,clock:()=>clock,setClock:(at:number)=>{clock=at;}};
}

test('five markets due at once at 5 RPM: every one resolves in the same tick without exceeding the minute',sqlOptions,()=>withDatabase(async database=>{
 const due=await fiveDueMarkets(database);
 const provider=sharedProvider(due.clock,()=>100,()=>false);
 const budget=tradingBudget({rpm:5,now:due.clock});
 const port=quotaPort(budget);
 const main=client(provider,due.clock,port,'resolve');
 const resolver=new TradingResolution(database,{coingecko:main},{now:due.clock,coinGecko:main,budget});
 due.setClock(due.windowEnd+DATA_DELAY_MS.coingecko_market_chart);
 const decisions=await resolver.resolvePending(run);
 const rows=(await marketRows(database) as {evidence:unknown}[]).filter(row=>row.evidence).length;
 assert.equal(decisions.length,5,'all five are decided');
 assert.equal(rows,5);
 assert.equal(provider.accepted.length,5,'and with exactly five calls, none refused by the provider');
 assert.deepEqual(provider.rejected,[]);
}));

test('a reference answered 429 in the previous minute never costs a due resolution its call, and neither can creation or chat',sqlOptions,()=>withDatabase(async database=>{
 const due=await fiveDueMarkets(database);
 const provider=sharedProvider(due.clock,()=>100,()=>false);
 const budget=tradingBudget({rpm:5,now:due.clock});
 const port=quotaPort(budget);
 const main=client(provider,due.clock,port,'resolve'),optional=client(provider,due.clock,port,'optional'),creation=client(provider,due.clock,port,'main');
 const resolver=new TradingResolution(database,{coingecko:main},{now:due.clock,coinGecko:optional,budget});
 // One reference goes out just before the tick and CoinGecko refuses it with a 429: its call still counts.
 due.setClock(due.windowStart+DATA_DELAY_MS.coingecko_market_chart);
 provider.failNext(429);
 await resolver.resolvePending(run);
 await database.query(`UPDATE plot_private.trading_market_resolution SET reference_due_at=$2 WHERE namespace=$1`,[database.namespace,new Date(due.clock())]);
 await resolver.recordReferences();
 assert.ok(provider.rejected.length>=1,'a reference was sent and the provider refused it with a 429');
 // Creation and chat then use two more calls of the same minute, 1 ms before the resolution tick.
 due.setClock(due.windowEnd+DATA_DELAY_MS.coingecko_market_chart-1);
 await creation.coinMarkets(['solana']);
 await creation.simplePrice('bitcoin');
 due.setClock(due.windowEnd+DATA_DELAY_MS.coingecko_market_chart);
 const refusedBefore=provider.rejected.length,acceptedBefore=provider.accepted.length;
 const decisions=await resolver.resolvePending(run);
 assert.equal(decisions.length,3,'the three places left of the minute still decide three markets');
 assert.equal(provider.rejected.length,refusedBefore,'and none of the resolution calls was refused by the provider');
 assert.equal(provider.accepted.length-acceptedBefore,3);
}));

test('reference reads: one request per window (both ends), a window without data backs off, and no window is starved',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE,longEnd=windowEnd+15*MINUTE;
 const missing=new Set<number>([windowStart]);
 const {client,calls}=seriesCoinGecko({clock:()=>clock,missing,price:at=>(at===windowStart?59.55:59.61)});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction'],cadenceMinutes:5});
 await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 // A second market for the same asset and start but another end: it needs its own request.
 await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,title,outcomes,outcome_labels,phase,closes_at,timeout_at,wallet,operator_managed)
  SELECT namespace,'456'::text,prediction,title,outcomes,outcome_labels,phase,closes_at,timeout_at,wallet,operator_managed FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster='123'`,[database.namespace]);
 await database.query(`INSERT INTO plot_private.trading_market_resolution(namespace,broadcaster,prediction,login,asset,template,rule,window_start,window_end,threshold,data_source,opened_at)
  SELECT namespace,'456'::text,prediction,'other_streamer'::text,asset,template,rule,window_start,$2::timestamptz,threshold,data_source,opened_at FROM plot_private.trading_market_resolution WHERE namespace=$1 AND broadcaster='123'`,
  [database.namespace,new Date(longEnd)]);
 const resolver=new TradingResolution(database,{coingecko:client},{now:()=>clock,coinGecko:client});
 clock=windowStart+DATA_DELAY_MS.coingecko_market_chart;
 calls.length=0;
 assert.deepEqual(await resolver.recordReferences(),[],'no start point yet: nothing is stored');
 assert.deepEqual(calls.map(url=>url.searchParams.get('to')).sort(),[String((windowEnd+FIVE)/1000),String((longEnd+FIVE)/1000)].sort(),'one request per window end');
 missing.clear();
 clock+=10_000;calls.length=0;
 await resolver.recordReferences();
 assert.equal(calls.length,0,'a window without data backs off before it is tried again');
 clock+=REFERENCE_RETRY_MS;
 assert.equal((await resolver.recordReferences()).length,2);
 const {rows}=await database.query<{reference:{request:{params:{to:string}}};window_end:Date}>('SELECT r.reference,r.window_end FROM plot_private.trading_market_resolution r WHERE r.namespace=$1',[database.namespace]);
 assert.equal(rows.find(row=>row.window_end.getTime()===windowEnd)!.reference.request.params.to,String((windowEnd+FIVE)/1000));
 assert.equal(rows.find(row=>row.window_end.getTime()===longEnd)!.reference.request.params.to,String((longEnd+FIVE)/1000),'each reference publishes its own window request');
}));

test('the reference queue is walked in pages: five stuck windows never starve the sixth, nor the fifty-first',sqlOptions,()=>withDatabase(async database=>{
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const stuckStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE;
 const stuckEnd=stuckStart+60*MINUTE;
 // The stuck windows watch coins that never publish their start point; the good one watches SOL, which does.
 const {client}=seriesCoinGecko({clock:()=>clock,price:at=>(at===stuckStart||at===stuckStart+10*MINUTE?59.55:59.6)});
 const {client:stuck}=seriesCoinGecko({clock:()=>clock,missing:new Set<number>([stuckStart]),price:()=>1});
 const {channels,channel}=await tradingChannel(database,SOL,{templates:['direction'],cadenceMinutes:5});
 await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:WALLET,providerId:'solana-devnet',now:()=>clock}).create(channel);
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>'',marketView:async()=>{throw new Error('offline');}})} as unknown as MarketProviders;
 // The good window starts after the stuck ones' backoff, so only paging past the fifty stuck rows can reach it.
 const goodStart=stuckStart+10*MINUTE;
 const insert=async(broadcaster:string,prediction:string,end:number,windowStart:number)=>{
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,title,outcomes,outcome_labels,phase,closes_at,timeout_at,wallet,operator_managed)
   VALUES($1,$2,$3,'sample','["0","1"]'::jsonb,'{"0":"Yes","1":"No"}'::jsonb,'open',$4,$5,$6,true)`,[database.namespace,broadcaster,prediction,new Date(stuckStart-2*MINUTE),new Date(end+86_400_000),WALLET]);
  await database.query(`INSERT INTO plot_private.trading_market_resolution(namespace,broadcaster,prediction,login,asset,template,rule,window_start,window_end,threshold,data_source,opened_at,reference_due_at)
   VALUES($1,$2,$3,'other_streamer',$4::jsonb,'direction','close_above_open',$5,$6,NULL,'coingecko_market_chart',$5,$5)`,
   [database.namespace,broadcaster,prediction,JSON.stringify(broadcaster==='999'?SOL:({kind:'coin',coingeckoId:`pepe${broadcaster}`,symbol:'PEPE',name:'Pepe'} as TradingAsset)),new Date(broadcaster==='999'?goodStart:windowStart),new Date(end)]);
 };
 // Fifty windows that never get their start point are in the queue ahead of one that has it: without pages the
 // good one would never be asked (50 stuck windows, 5 requests a pass). Stuck windows of other windows keep the
 // queue full; the good window's own window is one page and a bit long in the queue.
 const backoffAt=stuckStart+5*MINUTE;
 for(let i=0;i<50;i++)await insert(String(300+i),`plot-stuck-${i}`,stuckEnd+(i%2)*15*MINUTE,stuckStart-(i%3)*5*MINUTE);
 await insert('999','plot-good',goodStart+15*MINUTE,goodStart);
 // The stuck windows have already been tried once: their due time is after the good window's, so the good window
 // is only reachable past the first page only if the queue pages through it.
 await database.query(`UPDATE plot_private.trading_market_resolution SET reference_due_at=$2 WHERE namespace=$1 AND broadcaster<>'999'`,[database.namespace,new Date(backoffAt)]);
 clock=goodStart+DATA_DELAY_MS.coingecko_market_chart;
 const sources={coingecko:{marketChartRange:(id:string,from:number,to:number)=>id.startsWith('pepe')?stuck.marketChartRange(id,from,to):client.marketChartRange(id,from,to),poolOhlcvMinute:client.poolOhlcvMinute.bind(client),requestUrl:client.requestUrl.bind(client),plan:client.plan}};
 const resolver=new TradingResolution(database,sources,{now:()=>clock,coinGecko:client});
 for(let minute=0;minute<14;minute++){
  clock=goodStart+DATA_DELAY_MS.coingecko_market_chart+minute*MINUTE;
  await resolver.recordReferences();
  const [seen]=await readMarkets(database,providers,{kind:'ids',ids:[{broadcaster:'999',prediction:'plot-good'}]});
  if(seen.trading?.reference)break;
 }
 const [good]=await readMarkets(database,providers,{kind:'ids',ids:[{broadcaster:'999',prediction:'plot-good'}]});
 assert.equal(good.trading?.reference?.price,59.55,'the window past the first page gets its point during its window');
 assert.ok(clock<=goodStart+DATA_DELAY_MS.coingecko_market_chart+MAX_REFERENCE_QUEUE_TICKS*MINUTE,`within ${MAX_REFERENCE_QUEUE_TICKS} passes of the queue starting (${Math.round((clock-goodStart-DATA_DELAY_MS.coingecko_market_chart)/MINUTE)} min)`);
 // And a stuck window was moved back, not retried every pass.
 const {rows}=await database.query<{reference_due_at:Date}>
  ('SELECT reference_due_at FROM plot_private.trading_market_resolution WHERE namespace=$1 AND broadcaster=$2 ORDER BY prediction LIMIT 1',[database.namespace,'300']);
 // A stuck window that was tried has its next attempt in the future, so it no longer heads the queue.
 assert.ok(rows[0].reference_due_at===null||rows[0].reference_due_at.getTime()>=clock,'a window without data waits its backoff instead of holding the queue');
}));
