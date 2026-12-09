import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import type {Database} from '../src/cloud/database.js';
import {reconcileTwitchMarkets,type ChainMarketState} from '../src/cloud/plot/twitch.js';
import {TradingChannels,DEFAULT_TRADING_SETTINGS,type TradingCandidate} from '../src/cloud/trading-channels.js';
import {TradingCreation,momentumTrigger,observationWindow,planTradingMarket,tradingWorkers,type SeriesPoint,type TradingCreationSources} from '../src/cloud/trading-creation.js';
import {DATA_DELAY_MS,DATA_UNAVAILABLE_GRACE_MS,MISSING_POINT_GRACE_MS,TradingResolution,decideTradingMarket,fetchWindowSeries,type TradingMarketRule,type TradingSeries} from '../src/cloud/trading-resolution.js';
import {readMarkets} from '../src/markets/read.js';
import type {MarketProviders} from '../src/markets/registry.js';
import {pickConfirmedPool} from '../src/trading/stats.js';
import type {PoolStats,TradingAsset} from '../src/trading/types.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';
import {FIVE,MINUTE,seriesCoinGecko} from './fixtures/trading-series.js';
import {ORCA_SOL_USDC,SOL_MINT,fixtureCoinGecko} from './fixtures/trading.js';

const SOL:TradingAsset={kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'};
const BONK:TradingAsset={kind:'solana_token',mint:'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',pool:'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',symbol:'Bonk',name:'Bonk'};
const T=Date.parse('2026-12-09T15:15:00Z');
const request={endpoint:'/coins/solana/market_chart/range',params:{vs_currency:'usd',from:'1',to:'2'}};
const rule=(extra:Partial<TradingMarketRule>={}):TradingMarketRule=>({asset:SOL,template:'direction',rule:'close_above_open',windowStart:T,windowEnd:T+15*MINUTE,closesAt:T-90_000,threshold:null,source:'coingecko_market_chart',...extra});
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
 const down:TradingSeries={ok:false,reason:'rate_limited',request};
 assert.deepEqual(decideTradingMarket(rule(),down,after+60*MINUTE),{phase:'pending',reason:'data_delayed'});
 const gone=decideTradingMarket(rule(),down,T+15*MINUTE+DATA_UNAVAILABLE_GRACE_MS);
 assert.equal(gone.phase==='canceled'&&gone.reason,'data_unavailable');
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
  ['direction','close_above_open','¿SOL termina arriba de su precio de las 15:20 UTC a las 15:35 UTC?',['Sí, termina arriba','No, igual o abajo'],null]);
 assert.deepEqual([direction.closesAt,direction.window.start],[now+180_000,Date.parse('2026-12-09T15:20:00Z')]);
 const move=plan({lastTemplate:'direction'});
 assert.ok(!('skip' in move));
 // Half the windows move +1% and half -0.990099%: the median is 0.995, rounded to 1.00.
 assert.equal(move.template,'move');assert.equal(move.threshold,1);
 assert.equal(move.title,'¿SOL se mueve 1,00% o más (para arriba o para abajo) entre las 15:20 y las 15:35 UTC?');
 assert.deepEqual(move.options,['Sí, 1,00% o más','No, menos de 1,00%']);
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
 assert.deepEqual([momentum.template,momentum.rule,momentum.title],['momentum','close_above_open','SOL subió 2,90% en 5 min. ¿Termina arriba de su precio de las 15:20 UTC a las 15:35 UTC?']);
 const drop=plan({templates:['momentum'],series:day(i=>(i===286?97:i%2?100.1:100),now)});
 assert.ok(!('skip' in drop));
 assert.deepEqual([drop.rule,drop.options],['close_below_open',['Sí, termina abajo','No, igual o arriba']]);
 assert.match(drop.title,/^SOL bajó 3,10% en 5 min\. ¿Termina abajo/);
 const volume=momentumTrigger(day(i=>(i%2?100.1:100),now,i=>(i===286?50_000:10_000)),3,now);
 assert.deepEqual([volume?.by,volume?.ratio],['volume',5]);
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
 assert.deepEqual(market.outcome_labels,{0:'Sí, termina arriba',1:'No, igual o abajo'});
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
 assert.deepEqual(open.trading,{asset:SOL,template:'direction',rule:'close_above_open',windowStart:new Date(windowStart).toISOString(),windowEnd:new Date(windowEnd).toISOString(),thresholdPct:null,source:'coingecko_market_chart',evidence:null});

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
  const coingecko={marketChartRange:series.marketChartRange.bind(series),poolOhlcvMinute:series.poolOhlcvMinute.bind(series),token:recorded.token.bind(recorded),tokenPools:recorded.tokenPools.bind(recorded)};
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
