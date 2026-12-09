import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import {
 DEFAULT_TRADING_SETTINGS,TradingChannels,TradingConflict,TradingDataUnavailable,TradingInputError,tradingSettingsSchema,
} from '../src/cloud/trading-channels.js';
import {withDatabase,sqlOptions,testDatabaseUrl} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {ORCA_SOL_USDC,SOL_MINT,fixtureTradingSources} from './fixtures/trading.js';

const SOL=SOL_MINT,ORCA=ORCA_SOL_USDC;
const sources=fixtureTradingSources;
const fakeDatabase={namespace:'none'} as never;

test('settings default to manual markets and reject out-of-range rules',()=>{
 assert.deepEqual(DEFAULT_TRADING_SETTINGS,{autoOpen:false,templates:['direction','move'],windowMinutes:15,cadenceMinutes:20,betSeconds:180});
 assert.deepEqual(tradingSettingsSchema.parse({autoOpen:true,templates:['momentum'],windowMinutes:60,cadenceMinutes:5,betSeconds:60}),{autoOpen:true,templates:['momentum'],windowMinutes:60,cadenceMinutes:5,betSeconds:60});
 for(const bad of [{windowMinutes:20},{betSeconds:59},{betSeconds:301},{templates:[]},{templates:['direction','direction']},{templates:['spike']},{cadenceMinutes:7},{cadenceMinutes:0},{autoOpen:'yes'},{extra:true}]){
  assert.equal(tradingSettingsSchema.safeParse(bad).success,false,JSON.stringify(bad));
 }
});

test('a name search lists coins with their aggregated price and Solana tokens with a checked reference pool',async()=>{
 const {sources:s,calls}=sources({unlisted:true,secondPool:true});
 const {candidates,partial}=await new TradingChannels(fakeDatabase,s).search('SOL');
 assert.equal(partial,false);
 assert.ok(candidates.length<=5);
 const [solana,...rest]=candidates;
 assert.deepEqual(solana.asset,{kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'});
 assert.equal(solana.priceUsd,59.55);
 assert.deepEqual(solana.liquidity,{kind:'market',volume24hUsd:2626228144,marketCapUsd:35364217492});
 const unpriced=rest.filter(candidate=>candidate.ref.kind==='coin');
 assert.deepEqual(unpriced.map(candidate=>candidate.ref),[{kind:'coin',coingeckoId:'solana-name-service'},{kind:'coin',coingeckoId:'green-satoshi-token'}]);
 for(const candidate of unpriced)assert.deepEqual([candidate.asset,candidate.unavailable],[null,{reason:'no_price'}]);
 const token=candidates.find(candidate=>candidate.ref.kind==='solana_token')!;
 assert.deepEqual(token.asset,{kind:'solana_token',mint:SOL,pool:ORCA,symbol:'SOL',name:'Wrapped SOL'});
 assert.equal(token.liquidity?.kind,'pool');
 assert.deepEqual(token.liquidity&&token.liquidity.kind==='pool'&&[token.liquidity.dex,token.liquidity.poolName,Math.round(token.liquidity.reserveUsd)],['orca','SOL / USDC',14633384]);
 assert.ok(calls.length<=7,`${calls.length} calls`);
 assert.equal(calls.filter(url=>url.pathname.endsWith('/coins/markets')).length,1,'one call prices every coin');
});

test('a token whose pools all fail the checks cannot be picked and says why',async()=>{
 const {sources:s}=sources({unlisted:true,spam:true});
 const {candidates}=await new TradingChannels(fakeDatabase,s).search(SOL);
 assert.equal(candidates.length,1);
 const [token]=candidates;
 assert.equal(token.asset,null);
 assert.deepEqual(token.unavailable,{reason:'no_reference_pool',rejected:{few_trades:5}});
 await assert.rejects(new TradingChannels(fakeDatabase,s).setTradingAsset({login:'streamer',twitchId:'123',displayName:'Streamer'},token,'operator'),TradingInputError);
});

test('an unlisted token needs a second active pool on another DEX or quote that agrees within 1%',async()=>{
 // Orca is the only active SOL pool in the recording: its price matches GeckoTerminal's token price, which comes from Orca itself.
 const {candidates:[alone]}=await new TradingChannels(fakeDatabase,sources({unlisted:true}).sources).search(SOL);
 assert.deepEqual([alone.asset,alone.unavailable],[null,{reason:'no_reference_pool',rejected:{few_trades:5,unconfirmed_price:1}}]);
 const {candidates:[confirmed]}=await new TradingChannels(fakeDatabase,sources({unlisted:true,secondPool:true}).sources).search(SOL);
 assert.deepEqual(confirmed.asset,{kind:'solana_token',mint:SOL,pool:ORCA,symbol:'SOL',name:'Wrapped SOL'});
});

test('a mint CoinGecko lists comes back as its coin, priced and resolved with the aggregated price',async()=>{
 const {sources:s,calls}=sources();
 const channels=new TradingChannels(fakeDatabase,s);
 const {candidates}=await channels.search(SOL);
 assert.deepEqual(candidates.map(candidate=>[candidate.asset,candidate.priceUsd,candidate.source]),[[{kind:'coin',coingeckoId:'wrapped-solana',symbol:'SOL',name:'Wrapped SOL'},59.55,'coingecko']]);
 assert.equal(calls.filter(url=>url.pathname.endsWith('/pools')).length<=1,true);
 assert.deepEqual((await channels.resolve({kind:'solana_token',mint:SOL}))?.asset,{kind:'coin',coingeckoId:'wrapped-solana',symbol:'SOL',name:'Wrapped SOL'});
 // In a name search a listed token only shows up as its coin; Wrapped SOL is not among the top 3 coins for "SOL".
 const byName=await channels.search('SOL');
 assert.equal(byName.candidates.some(candidate=>candidate.ref.kind==='solana_token'),false);
});

test('a mint search returns that token; resolve looks a pick up again',async()=>{
 const {sources:s}=sources({unlisted:true,secondPool:true});
 const channels=new TradingChannels(fakeDatabase,s);
 const {candidates}=await channels.search(`  ${SOL} `);
 assert.deepEqual(candidates.map(candidate=>candidate.asset?.kind),['solana_token']);
 assert.equal((await channels.resolve({kind:'coin',coingeckoId:'solana'}))?.asset?.kind,'coin');
 assert.equal(await channels.resolve({kind:'coin',coingeckoId:'not-a-listed-coin'}),null);
 assert.equal((await channels.resolve({kind:'solana_token',mint:SOL}))?.asset?.kind,'solana_token');
 await assert.rejects(channels.resolve({kind:'solana_token',mint:'not a mint'}),/Invalid/);
 await assert.rejects(channels.resolve({kind:'coin',coingeckoId:'solana',symbol:'FAKE'}));
});

test('without a CoinGecko key the search fails as not configured and never reaches the network',async()=>{
 const {sources:s,calls}=sources({key:''});
 await assert.rejects(new TradingChannels(fakeDatabase,s).search('SOL'),(error:unknown)=>error instanceof TradingDataUnavailable&&error.reason==='not_configured');
 assert.equal(calls.length,0);
});

test('trading_channels stores one asset per channel with optimistic settings',sqlOptions,async()=>{
 await withDatabase(async database=>{
  const {rows:[table]}=await database.query<{rls:boolean}>("SELECT relrowsecurity AS rls FROM pg_class WHERE oid='plot_private.trading_channels'::regclass");
  assert.equal(table.rls,true);
  const {sources:s}=sources();
  const channels=new TradingChannels(database,s);
  const streamer={login:'streamer',twitchId:'123',displayName:'Streamer'};
  assert.equal(await channels.getTradingChannel('streamer'),null);
  const [solana]=(await channels.search('SOL')).candidates;

  const saved=await channels.setTradingAsset(streamer,solana,'operator');
  assert.deepEqual({...saved,assetUpdatedAt:typeof saved.assetUpdatedAt},{login:'streamer',twitchId:'123',displayName:'Streamer',asset:solana.asset,assetSource:'operator',assetUpdatedAt:'string',settings:DEFAULT_TRADING_SETTINGS,revision:1});
  assert.deepEqual(await channels.getTradingChannel('streamer'),saved);

  const rules={...DEFAULT_TRADING_SETTINGS,autoOpen:true,templates:['momentum'],windowMinutes:30};
  const configured=await channels.configure(streamer,{settings:rules,revision:1});
  assert.deepEqual([configured.settings,configured.revision,configured.asset,configured.assetUpdatedAt],[rules,2,solana.asset,saved.assetUpdatedAt]);
  await assert.rejects(channels.configure(streamer,{settings:rules,revision:1}),TradingConflict);
  await assert.rejects(channels.configure(streamer,{settings:{...rules,betSeconds:30},revision:2}));

  const token=(await channels.resolve({kind:'solana_token',mint:SOL}))!;
  const chat=await channels.setTradingAsset(streamer,token,'chat');
  assert.deepEqual([chat.asset,chat.assetSource,chat.settings,chat.revision],[token.asset,'chat',rules,3]);
  await assert.rejects(channels.setTradingAsset(streamer,token,'viewer' as never),TradingInputError);
  await assert.rejects(channels.setTradingAsset({...streamer,login:'Bad Login'},token,'operator'));

  const fresh=await channels.configure({login:'new_channel',twitchId:'789',displayName:'New'},{settings:DEFAULT_TRADING_SETTINGS,revision:0});
  assert.deepEqual([fresh.asset,fresh.assetSource,fresh.assetUpdatedAt,fresh.revision],[null,null,null,1]);

  // Twitch gave the login to another account: it starts from scratch.
  const renamed=await channels.setTradingAsset({login:'streamer',twitchId:'999',displayName:'New owner'},solana,'streamer');
  assert.deepEqual([renamed.twitchId,renamed.settings,renamed.assetSource],['999',DEFAULT_TRADING_SETTINGS,'streamer']);

  const listed=await channels.channels();
  assert.deepEqual(listed.map(entry=>[entry.login,entry.asset?.symbol??null]),[['new_channel',null],['streamer','SOL']]);
 });
});

const env=(extra:Record<string,string>={})=>({AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl!,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'public',...extra});

test('with PLOT_TRADING_ENABLED off nothing under /api/trading or the operator page answers',sqlOptions,async()=>{
 await withDatabase(async database=>{
  await withServer(cloudApp(database,env({PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),undefined,{tradingSources:sources().sources}),async base=>{
   for(const [path,init] of [['/api/trading/streamer',{}],['/api/trading/operator/channels',{}],['/api/trading/operator/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'fixture-password'})}],['/operador/trading',{}],['/operador/trading/index.html',{}]] as const){
    assert.equal((await fetch(base+path,init)).status,404,path);
   }
  });
 });
});

test('the trading API: public read, streamer for their own channel, operator with its password',sqlOptions,async()=>{
 await withDatabase(async(database,accounts)=>{
  const streamer=await accounts.walletLogin('fixture-wallet');
  await accounts.linkTwitch(streamer.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
  const profile=await accounts.me(streamer.token);
  await database.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[database.namespace,profile.id]);
  const viewer=await accounts.walletLogin('viewer-wallet');
  const {sources:s}=sources({unlisted:true,secondPool:true});
  await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),undefined,{tradingSources:s}),async base=>{
   const call=(path:string,init:{token?:string;cookie?:string;body?:unknown;method?:string}={})=>fetch(base+path,{method:init.method??(init.body===undefined?'GET':'POST'),
    headers:{...(init.token?{authorization:`Bearer ${init.token}`}:{}),...(init.cookie?{cookie:init.cookie}:{}),...(init.body===undefined?{}:{'content-type':'application/json'})},
    body:init.body===undefined?undefined:JSON.stringify(init.body)});

   assert.equal((await call('/api/trading/streamer/channel')).status,401);
   assert.equal((await call('/api/trading/streamer/channel',{token:viewer.token})).status,403);
   assert.equal((await call('/api/trading/streamer/search?q=SOL',{token:viewer.token})).status,403);

   // Public read: 404 until the channel watches something. The fixture channel is literally called "streamer".
   assert.equal((await call('/api/trading/streamer')).status,404);
   assert.equal((await call('/api/trading/operator')).status,404);
   assert.equal((await call('/api/trading/no_such_channel')).status,404);
   assert.equal((await call('/api/trading/Not%20valid')).status,404);

   const mine=await (await call('/api/trading/streamer/channel',{token:streamer.token})).json();
   assert.deepEqual([mine.channel.login,mine.channel.revision,mine.channel.asset],['streamer',0,null]);
   const found=await (await call('/api/trading/streamer/search?q=SOL',{token:streamer.token})).json();
   assert.equal(found.candidates[0].ref.coingeckoId,'solana');
   assert.equal((await call('/api/trading/streamer/search?q=',{token:streamer.token})).status,400);
   // The browser sends a reference; the server looks the asset up again and ignores anything else.
   assert.equal((await call('/api/trading/streamer/asset',{token:streamer.token,body:{ref:{kind:'coin',coingeckoId:'solana',symbol:'FAKE'}}})).status,400);
   assert.equal((await call('/api/trading/streamer/asset',{token:streamer.token,body:{ref:{kind:'coin',coingeckoId:'not-a-listed-coin'}}})).status,400);
   const set=await call('/api/trading/streamer/asset',{token:streamer.token,body:{ref:{kind:'coin',coingeckoId:'solana'}}});
   assert.equal(set.status,200);
   assert.deepEqual((await set.json()).channel.asset,{kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'});
   const read=await call('/api/trading/streamer');
   assert.equal(read.status,200);
   const shown=await read.json();
   assert.deepEqual([shown.login,shown.displayName,shown.asset.coingeckoId,shown.assetSource],['streamer','Streamer','solana','streamer']);
   assert.equal('settings' in shown,false);
   const saved=await call('/api/trading/streamer/settings',{token:streamer.token,body:{settings:{...DEFAULT_TRADING_SETTINGS,autoOpen:true},revision:1}});
   assert.equal(saved.status,200);
   assert.equal((await call('/api/trading/streamer/settings',{token:streamer.token,body:{settings:DEFAULT_TRADING_SETTINGS,revision:1}})).status,409);
   assert.equal((await call('/api/trading/streamer/settings',{token:streamer.token,body:{settings:{...DEFAULT_TRADING_SETTINGS,windowMinutes:20},revision:2}})).status,400);

   // Operator: closed without its session, opened with the operator password.
   assert.equal((await call('/api/trading/operator/channels')).status,401);
   assert.equal((await call('/api/trading/operator/channels',{token:streamer.token})).status,401);
   assert.equal((await call('/api/trading/operator/session',{body:{password:'wrong'}})).status,401);
   const login=await call('/api/trading/operator/session',{body:{password:'fixture-password'}});
   assert.equal(login.status,204);
   const setCookie=login.headers.get('set-cookie')!;
   assert.match(setCookie,/HttpOnly/i);assert.match(setCookie,/Path=\/api\/trading\/operator/);assert.match(setCookie,/SameSite=Strict/i);
   const cookie=setCookie.split(';')[0];
   assert.equal((await call('/api/trading/operator/channels',{cookie:cookie.replace(/.$/,c=>c==='A'?'B':'A')})).status,401);
   const list=await (await call('/api/trading/operator/channels',{cookie})).json();
   assert.deepEqual(list.channels.map((entry:{login:string;asset:{symbol:string}|null})=>[entry.login,entry.asset?.symbol]),[['streamer','SOL']]);
   const other=await (await call('/api/trading/operator/channels/other_streamer',{cookie})).json();
   assert.deepEqual([other.channel.twitchId,other.channel.revision],['456',0]);
   const token=await call('/api/trading/operator/channels/other_streamer/asset',{cookie,body:{ref:{kind:'solana_token',mint:SOL}}});
   assert.equal(token.status,200);
   assert.deepEqual((await token.json()).channel.asset,{kind:'solana_token',mint:SOL,pool:ORCA,symbol:'SOL',name:'Wrapped SOL'});
   assert.equal((await (await call('/api/trading/other_streamer')).json()).assetSource,'operator');
   assert.equal((await call('/api/trading/operator/channels/other_streamer/settings',{cookie,body:{settings:DEFAULT_TRADING_SETTINGS,revision:1}})).status,200);
   assert.equal((await call('/api/trading/operator/search?q=SOL',{cookie})).status,200);
   assert.equal((await call('/api/trading/operator/channels/Not%20valid',{cookie})).status,400);
   assert.equal((await call('/api/trading/operator/session',{cookie,method:'DELETE'})).status,204);
  });
 });
});
