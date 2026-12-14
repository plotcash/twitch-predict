import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import {TradingChannels,TradingDataUnavailable} from '../src/cloud/trading-channels.js';
import {
 CONCENTRATION_PCT,LIQUIDITY_USD,MIN_PRESSURE_TRADES,TradingContextService,coinSafetyPhrase,liquidityPhrase,movesSummary,pressurePhrase,tokenSafetyChecks,
 type SafetyInput,
} from '../src/cloud/trading-context.js';
import {formatCompactUsd,formatPercent,formatPriceUsd} from '../src/trading/format.js';
import type {PricePoint,TradingAsset} from '../src/trading/types.js';
import {withDatabase,sqlOptions,testDatabaseUrl} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {ORCA_SOL_USDC,SOL_MINT,fixtureTradingSources} from './fixtures/trading.js';

const COIN:TradingAsset={kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'};
const TOKEN:TradingAsset={kind:'solana_token',mint:SOL_MINT,pool:ORCA_SOL_USDC,symbol:'SOL',name:'Wrapped SOL'};
const safe:SafetyInput={mintAuthority:'no',freezeAuthority:'no',isHoneypot:'unknown',top10HoldersPct:40,poolCreatedAt:'2026-05-01T00:00:00Z',now:Date.parse('2026-12-09T12:00:00Z')};

test('money is shortened for reading and prices keep their small digits',()=>{
 assert.deepEqual([14_633_384,2_626_228_144,820_000,42,1_500,35_364_217_492].map(formatCompactUsd),['$14.6M','$2.6B','$820K','$42','$1.5K','$35.4B']);
 assert.deepEqual([59.55,1234.5,0.5044,0.00001234].map(formatPriceUsd),['$59.55','$1,234.50','$0.5044','$0.00001234']);
 assert.deepEqual([-0.5044,1.2,12.34].map(formatPercent),['0.50%','1.20%','12.3%']);
});

test('liquidity: a pool is easy from $1M, small from $100K, thin from $10K and nearly empty below',()=>{
 const tone=(reserveUsd:number)=>liquidityPhrase({reserveUsd,dex:'orca'}).tone;
 assert.deepEqual([LIQUIDITY_USD.easy,LIQUIDITY_USD.easy-1,LIQUIDITY_USD.small,LIQUIDITY_USD.small-1,LIQUIDITY_USD.thin,LIQUIDITY_USD.thin-1].map(tone),['good','neutral','neutral','warn','warn','danger']);
 assert.equal(liquidityPhrase({reserveUsd:14_633_384,dex:'orca'}).text,'Easy to buy and sell: $14.6M in Orca');
 assert.equal(liquidityPhrase({reserveUsd:5_000,dex:'raydium-clmm'}).text,'Almost no liquidity: it can be hard to sell even if the price looks fine ($5K in Raydium Clmm)');
 assert.match(liquidityPhrase({reserveUsd:2_000_000,dex:null}).text,/\$2M in the pool$/);
});

test('liquidity of a coin is read from its volume',()=>{
 assert.deepEqual([2_626_228_144,3_000_000,200_000,null].map(volume24hUsd=>liquidityPhrase({volume24hUsd}).tone),['good','neutral','warn','neutral']);
 assert.equal(liquidityPhrase({volume24hUsd:2_626_228_144}).text,'Easy to buy and sell: $2.6B traded per day');
});

test('pressure: 60 % of the trades of the last hour decide a side, and few trades say so',()=>{
 assert.equal(pressurePhrase({buys:587,sells:1030}).text,'Last hour: more sells than buys (1030 vs 587)');
 assert.equal(pressurePhrase({buys:1030,sells:587}).text,'Last hour: more buys than sells (1030 vs 587)');
 assert.equal(pressurePhrase({buys:60,sells:40}).direction,'buys');
 assert.equal(pressurePhrase({buys:59,sells:41}).direction,'balanced');
 assert.equal(pressurePhrase({buys:590,sells:410}).text,'Last hour: buys and sells are roughly even (590 and 410)');
 assert.equal(pressurePhrase({buys:41,sells:59}).direction,'balanced');
 assert.equal(pressurePhrase({buys:40,sells:60}).direction,'sells');
 assert.equal(pressurePhrase({buys:MIN_PRESSURE_TRADES/2,sells:MIN_PRESSURE_TRADES/2}).direction,'balanced');
 assert.equal(pressurePhrase({buys:MIN_PRESSURE_TRADES-1,sells:0}).text,'Last hour: almost no trades (19 trades)');
 assert.equal(pressurePhrase({buys:1,sells:0}).text,'Last hour: almost no trades (1 trade)');
 assert.deepEqual([1.2,-3.456,0.1,null].map(change1hPct=>pressurePhrase({change1hPct}).direction),['up','down','flat','quiet']);
 assert.equal(pressurePhrase({change1hPct:-3.456}).text,'Last hour: the price fell 3.46%');
});

test('safety: the worst check leads and the creator powers are named plainly',()=>{
 assert.deepEqual(tokenSafetyChecks(safe),[{id:'safety',tone:'good',text:'No issues found in these checks: the creator can no longer mint more tokens or freeze accounts'}]);
 assert.deepEqual(tokenSafetyChecks({...safe,mintAuthority:'yes'}).map(check=>check.text),['Watch out: the creator can still mint more tokens']);
 assert.equal(tokenSafetyChecks({...safe,freezeAuthority:'yes'})[0].text,'Watch out: the creator can freeze accounts and block sales');
 assert.equal(tokenSafetyChecks({...safe,mintAuthority:'yes',freezeAuthority:'yes'})[0].text,'Watch out: the creator can still mint more tokens and freeze accounts');
 const worst=tokenSafetyChecks({...safe,isHoneypot:'yes',mintAuthority:'yes',top10HoldersPct:CONCENTRATION_PCT});
 assert.deepEqual(worst.map(check=>check.tone),['danger','warn','warn']);
 assert.equal(worst[0].text,'Danger: this looks like a trap, you may not be able to sell');
 assert.equal(worst[2].text,'Watch out: 10 wallets hold 80% of the tokens');
 assert.equal(tokenSafetyChecks({...safe,top10HoldersPct:CONCENTRATION_PCT-1}).length,1);
 assert.equal(tokenSafetyChecks({...safe,poolCreatedAt:'2026-12-09T09:00:00Z'})[0].text,'Watch out: this pool is very new (3 hours old)');
 assert.equal(tokenSafetyChecks({...safe,poolCreatedAt:'2026-12-08T12:00:01Z'})[0].tone,'warn');
 assert.equal(tokenSafetyChecks({...safe,poolCreatedAt:'2026-12-08T12:00:00Z'})[0].tone,'good');
 assert.deepEqual(tokenSafetyChecks({...safe,mintAuthority:'unknown'}).map(check=>check.tone),['neutral']);
});

test('safety of a coin is its place in the ranking',()=>{
 assert.deepEqual([7,100,101,1000,1001,null].map(rank=>coinSafetyPhrase(rank).tone),['good','good','neutral','neutral','warn','warn']);
 assert.equal(coinSafetyPhrase(7).text,'Large coin: ranked #7 by market cap');
 assert.equal(coinSafetyPhrase(null).text,'Watch out: not ranked by market cap on CoinGecko');
});

const series=(count:number,price:(index:number)=>number):PricePoint[]=>Array.from({length:count},(_,index)=>({at:Date.UTC(2026,11,9)+index*300_000,price:price(index),source:'coingecko_market_chart'}));

test('moves: the threshold is the round percentage that was reached about half of the time',()=>{
 // Every 15-minute window of this series moves exactly +1 %, which a 0.5 % threshold always reaches and a 2 % one never does.
 const steady=movesSummary(series(288,index=>100*1.01**(index/3)),'SOL')!;
 assert.equal(steady.windowMinutes,15);
 assert.ok(steady.thresholdPct>=0.5&&steady.thresholdPct<=1,String(steady.thresholdPct));
 const alternating=movesSummary(series(288,index=>(Math.floor(index/3)%2===0?100:101)),'SOL')!;
 assert.equal(alternating.text,`In the last 24 h, SOL moved more than ${alternating.thresholdPct}% in 15 min in ${Math.round(alternating.frequency*10)} of every 10 windows`);
 assert.equal(movesSummary(series(20,()=>100),'SOL'),null,'less than 3 hours is not a day');
 assert.equal(movesSummary([],'SOL'),null);
 const flat=movesSummary(series(288,()=>100),'SOL')!;
 assert.match(flat.text,/in fewer than 1 of every 10 windows$/);
});

test('a coin gets its price, market numbers, a sparkline and three sentences',async()=>{
 const {sources,calls}=fixtureTradingSources();
 const service=new TradingContextService(sources.coingecko);
 const context=await service.get(COIN);
 assert.deepEqual([context.priceUsd,context.change24hPct,context.marketCapUsd,context.marketCapRank,context.volume24hUsd],[59.55,-0.5044,35364217492,7,2626228144]);
 assert.equal(typeof context.change1hPct,'number');
 assert.ok(context.sparkline&&context.sparkline.prices.length>=60&&context.sparkline.prices.length<=96);
 assert.deepEqual(context.phrases.map(phrase=>phrase.id),['liquidity','pressure','safety']);
 assert.equal(context.phrases[0].text,'Easy to buy and sell: $2.6B traded per day');
 assert.equal(context.phrases[2].text,'Large coin: ranked #7 by market cap');
 assert.equal(context.onchain,null);
 assert.match(context.moves!.text,/^In the last 24 h, SOL moved more than [\d.]+% in 15 min (in \d+ of every 10 windows|in fewer than 1 of every 10 windows|in almost every window)$/);
 assert.deepEqual([context.links.coingecko,context.links.geckoterminal,context.attribution],['https://www.coingecko.com/en/coins/solana',null,{coingecko:true,geckoterminal:false}]);
 assert.deepEqual([context.stale,context.missing],[false,[]]);
 assert.equal(calls.length,2);
});

test('the chart of a coin is asked inside the last day, where CoinGecko answers 5-minute points',async()=>{
 // CoinGecko's auto granularity: "1 day from current time = 5-minutely, 1 day from any other time = hourly",
 // so a range of exactly 24 h comes back hourly and leaves no point near "one hour ago".
 const now=Date.parse('2026-12-09T12:00:00Z'),second=1000,day=24*60*60*second;
 const {sources,calls}=fixtureTradingSources();
 await new TradingContextService(sources.coingecko,{now:()=>now}).get(COIN);
 const chart=calls.find(url=>url.pathname.endsWith('/market_chart/range'))!;
 const from=Number(chart.searchParams.get('from'))*second,to=Number(chart.searchParams.get('to'))*second;
 assert.equal(to,now,'the series ends now');
 assert.ok(to-from<day,`the range is shorter than a day: ${to-from} ms`);
 assert.ok(day-(to-from)<=15*60*second,`and it is a day but for the margin: ${day-(to-from)} ms`);
});

test('a Solana token adds the pool, the trades of the last hour and the safety of the mint',async()=>{
 const {sources}=fixtureTradingSources();
 const context=await new TradingContextService(sources.coingecko).get(TOKEN);
 assert.equal(context.priceUsd,59.542665135);
 assert.deepEqual(context.phrases.map(phrase=>phrase.text),[
  'Easy to buy and sell: $14.6M in Orca',
  'Last hour: more sells than buys (988 vs 605)',
  'No issues found in these checks: the creator can no longer mint more tokens or freeze accounts',
 ]);
 const {onchain}=context;
 assert.deepEqual([onchain?.dex,onchain?.poolName,onchain?.mintAuthority,onchain?.freezeAuthority,onchain?.gtVerified,onchain?.holders,onchain?.top10HoldersPct,onchain?.buys1h,onchain?.sells1h],['orca','SOL / USDC','no','no',true,4370515,59.3687,605,988]);
 assert.equal(typeof onchain?.gtScore,'number');
 assert.equal(context.marketCapUsd,825813848.007362);
 assert.ok(context.sparkline);
 assert.equal(context.links.geckoterminal,`https://www.geckoterminal.com/solana/pools/${ORCA_SOL_USDC}`);
 assert.equal(context.links.coingecko,'https://www.coingecko.com/en/coins/wrapped-solana');
 assert.deepEqual(context.attribution,{coingecko:true,geckoterminal:true});
});

test('without the token info the card says it could not check, and still shows the rest',async()=>{
 const {sources,control}=fixtureTradingSources();
 control.noInfo=true;
 const context=await new TradingContextService(sources.coingecko).get(TOKEN);
 assert.deepEqual(context.missing,['safety']);
 assert.deepEqual(context.phrases[2],{id:'safety',tone:'neutral',text:'Could not check this token\'s safety right now'});
 assert.equal(context.phrases[0].tone,'good');
 assert.equal(context.onchain?.mintAuthority,null);
});

const failingMarket=(reason:'upstream'|'rate_limited',retryAfterMs?:number)=>async()=>({ok:false as const,reason,message:'down',request:{endpoint:'/coins/markets',params:{}},retryAfterMs});
/** The fixture client with some methods replaced; the rest still run on the client itself. */
const withOverrides=<T extends object>(source:T,overrides:Partial<Record<keyof T,unknown>>)=>Object.assign(Object.create(source),overrides) as T;

test('one answer per asset is shared for the TTL, by concurrent readers too, and callers get copies',async()=>{
 const {sources,calls}=fixtureTradingSources();
 let now=Date.parse('2026-12-09T12:00:00Z');
 const service=new TradingContextService(sources.coingecko,{now:()=>now,ttlMs:45_000});
 const [a,b,c]=await Promise.all([service.get(COIN),service.get(COIN),service.get(COIN)]);
 assert.deepEqual([b.fetchedAt,c.fetchedAt],[a.fetchedAt,a.fetchedAt]);
 assert.equal(calls.length,2,'one coins/markets and one chart call for three readers');
 a.phrases[0].text='changed by a reader';
 assert.notEqual((await service.get(COIN)).phrases[0].text,'changed by a reader');
 now+=44_000;
 await service.get(COIN);
 assert.equal(calls.length,2,'still inside the TTL');
 await service.get(TOKEN);
 assert.equal(calls.length,6,'another asset has its own answer: pools, token, info and candles');
});

test('the last good answer is served, marked stale, while CoinGecko is down, until it is too old',async()=>{
 let now=Date.parse('2026-12-09T12:00:00Z');
 const {sources}=fixtureTradingSources();
 let down=false;
 const live=sources.coingecko;
 const source=withOverrides(live,{coinMarket:(id:string)=>down?failingMarket('upstream')():live.coinMarket(id)});
 const service=new TradingContextService(source,{now:()=>now,ttlMs:45_000,staleMs:300_000});
 const fresh=await service.get(COIN);
 down=true;now+=60_000;
 const stale=await service.get(COIN);
 assert.deepEqual([stale.stale,stale.priceUsd,stale.fetchedAt],[true,fresh.priceUsd,fresh.fetchedAt]);
 now+=300_000;
 await assert.rejects(service.get(COIN),TradingDataUnavailable);
});

test('a failure is remembered: CoinGecko is not asked again until the backoff passes, and the stale answer covers it',async()=>{
 let now=Date.parse('2026-12-09T12:00:00Z'),down=false,asked=0;
 const {sources}=fixtureTradingSources();
 const live=sources.coingecko;
 const source=withOverrides(live,{coinMarket:(id:string)=>{asked++;return down?failingMarket('upstream')():live.coinMarket(id);}});
 const service=new TradingContextService(source,{now:()=>now,ttlMs:45_000,staleMs:600_000,failureBackoffMs:20_000});
 const fresh=await service.get(COIN);
 assert.equal(asked,1);
 down=true;now+=46_000;
 for(let reads=0;reads<10;reads++){
  const stale=await service.get(COIN);
  assert.deepEqual([stale.stale,stale.fetchedAt],[true,fresh.fetchedAt]);
  now+=1_000;
 }
 assert.equal(asked,2,'one failed attempt, then nine reads served without asking');
 now+=20_000;
 await service.get(COIN);
 assert.equal(asked,3,'asked again once the backoff passed');
 down=false;now+=25_000;
 assert.equal((await service.get(COIN)).stale,false);
 assert.equal(asked,4);
 assert.equal((await service.get(COIN)).stale,false);
 assert.equal(asked,4,'a good answer clears the failure and is cached again');
});

test('with nothing to fall back on, a failure is repeated for the backoff without asking, with the time left',async()=>{
 let now=Date.parse('2026-12-09T12:00:00Z'),asked=0;
 const {sources}=fixtureTradingSources();
 const source=withOverrides(sources.coingecko,{coinMarket:()=>{asked++;return failingMarket('upstream')();}});
 const service=new TradingContextService(source,{now:()=>now,failureBackoffMs:20_000});
 await assert.rejects(service.get(COIN),(error:unknown)=>error instanceof TradingDataUnavailable&&error.retryAfterMs===20_000);
 now+=5_000;
 await assert.rejects(service.get(COIN),(error:unknown)=>error instanceof TradingDataUnavailable&&error.reason==='upstream'&&error.retryAfterMs===15_000);
 assert.equal(asked,1);
 now+=15_000;
 await assert.rejects(service.get(COIN),TradingDataUnavailable);
 assert.equal(asked,2);
});

test('without a good answer to fall back on, a rate limit is reported with its Retry-After',async()=>{
 const {sources}=fixtureTradingSources();
 const service=new TradingContextService(withOverrides(sources.coingecko,{coinMarket:failingMarket('rate_limited',30_000)}));
 await assert.rejects(service.get(COIN),(error:unknown)=>error instanceof TradingDataUnavailable&&error.reason==='rate_limited'&&error.retryAfterMs===30_000);
});

const env=(extra:Record<string,string>={})=>({AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl!,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'public',...extra});

test('GET /api/trading/:login/context: 404 with the flag off or without an asset, then the context, with the key nowhere',sqlOptions,async()=>{
 await withDatabase(async database=>{
  // Unlisted, with a second pool: the SOL mint goes through the token path (a listed mint resolves as its coin since #182).
  const {sources}=fixtureTradingSources({unlisted:true,secondPool:true});
  const identity={login:'streamer',twitchId:'123',displayName:'Streamer'};
  await withServer(cloudApp(database,env(),undefined,{tradingSources:sources}),async base=>{
   assert.equal((await fetch(`${base}/api/trading/streamer/context`)).status,404);
  });
  await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true'}),undefined,{tradingSources:sources}),async base=>{
   const read=(login:string)=>fetch(`${base}/api/trading/${login}/context`);
   assert.equal((await read('streamer')).status,404,'no asset yet');
   assert.equal((await read('Not%20valid')).status,404);
   const channels=new TradingChannels(database,sources);
   const token=await channels.resolve({kind:'solana_token',mint:SOL_MINT}),coin=await channels.resolve({kind:'coin',coingeckoId:'solana'});
   await channels.setTradingAsset(identity,token!,'streamer');
   const response=await read('streamer');
   assert.equal(response.status,200);
   assert.equal(response.headers.get('cache-control'),'no-store');
   const text=await response.text(),body=JSON.parse(text);
   assert.deepEqual([body.login,body.displayName,body.context.asset.mint,body.context.phrases.length],['streamer','Streamer',SOL_MINT,3]);
   assert.equal(text.includes('CG-test-secret-key'),false);
   assert.equal(text.toLowerCase().includes('x-cg-'),false);
   await channels.setTradingAsset(identity,coin!,'streamer');
   assert.equal((await read('streamer')).status,200,'a channel that changes its asset is read again');
  });
  const unreachable=fixtureTradingSources();
  unreachable.control.down=true;
  await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true'}),undefined,{tradingSources:unreachable.sources}),async base=>{
   const down=await fetch(`${base}/api/trading/streamer/context`);
   assert.equal(down.status,503);
   assert.equal(down.headers.get('retry-after'),'20','CoinGecko failed without saying how long: the backoff of the service');
   assert.equal((await down.json()).reason,'upstream');
  });
 });
});
