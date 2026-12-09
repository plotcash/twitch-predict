import {test} from 'node:test';
import {createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import {
 DEFAULT_TRADING_SETTINGS,TradingChannels,TradingConflict,TradingDataUnavailable,TradingInputError,tradingSettingsSchema,
} from '../src/cloud/trading-channels.js';
import {withDatabase,sqlOptions,testDatabaseUrl} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {ORCA_SOL_USDC,SOL_MINT,fixtureTradingSources,fixtureTwitchStream} from './fixtures/trading.js';
import {fixtureProvider} from './fixtures/provider.js';
import type {Accounts} from '../src/cloud/accounts.js';
import type {Database} from '../src/cloud/database.js';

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

test('with PLOT_TRADING_ENABLED off nothing under /api/trading or the operator page answers, the config says nothing and CoinGecko is never called',sqlOptions,async()=>{
 await withDatabase(async database=>{
  const {sources:s,calls}=sources();
  await withServer(cloudApp(database,env({PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),fixtureProvider(),{tradingSources:s}),async base=>{
   for(const [path,init] of [['/api/trading/streamer/channel',{}],['/api/trading/streamer/search?q=SOL',{}],['/api/trading/streamer',{}],['/api/trading/operator/channels',{}],['/api/trading/operator/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'fixture-password'})}],['/operador/trading',{}],['/operador/trading/index.html',{}]] as const){
    assert.equal((await fetch(base+path,init)).status,404,path);
   }
   assert.equal('trading' in await (await fetch(base+'/api/plot/v1/config')).json(),false);
  });
  assert.equal(calls.length,0);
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
  await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),fixtureProvider(),{tradingSources:s}),async base=>{
   assert.equal((await (await fetch(base+'/api/plot/v1/config')).json()).trading,true);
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

async function registeredStreamer(database:Database,accounts:Accounts,id:string,login:string){
 const session=await accounts.walletLogin(`wallet-${login}`);
 await accounts.linkTwitch(session.token,{id,login,displayName:login,linkedAt:new Date().toISOString()});
 const profile=await accounts.me(session.token);
 await database.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[database.namespace,profile.id]);
 return session.token;
}
type Call=(path:string,init?:{token?:string;cookie?:string;body?:unknown;method?:string})=>Promise<Response>;
const caller=(base:string):Call=>(path,init={})=>fetch(base+path,{method:init.method??(init.body===undefined?'GET':'POST'),
 headers:{...(init.token?{authorization:`Bearer ${init.token}`}:{}),...(init.cookie?{cookie:init.cookie}:{}),...(init.body===undefined?{}:{'content-type':'application/json'})},
 body:init.body===undefined?undefined:JSON.stringify(init.body)});
const operatorCookie=async(call:Call)=>{const login=await call('/api/trading/operator/session',{body:{password:'fixture-password'}});assert.equal(login.status,204);return login.headers.get('set-cookie')!.split(';')[0];};

test('searches and picks are limited per streamer and for the operator, with a shared ceiling',sqlOptions,async()=>{
 await withDatabase(async(database,accounts)=>{
  const tokens=[await registeredStreamer(database,accounts,'101','alpha'),await registeredStreamer(database,accounts,'102','bravo'),await registeredStreamer(database,accounts,'103','charlie')];
  await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),undefined,{tradingSources:sources().sources}),async base=>{
   const call=caller(base),cookie=await operatorCookie(call);
   const statuses=async(count:number,request:()=>Promise<Response>)=>{const seen:number[]=[];for(let index=0;index<count;index++)seen.push((await request()).status);return seen;};
   // Picks: 10 per actor per minute.
   const picks=await statuses(11,()=>call('/api/trading/streamer/asset',{token:tokens[0],body:{ref:{kind:'coin',coingeckoId:'solana'}}}));
   assert.deepEqual(picks,[...Array(10).fill(200),429]);
   assert.equal((await call('/api/trading/operator/channels/other_streamer/asset',{cookie,body:{ref:{kind:'coin',coingeckoId:'solana'}}})).status,200,'one streamer cannot use up the operator');
   // A body that can never be valid is refused before it spends the budget.
   assert.equal((await call('/api/trading/streamer/asset',{token:tokens[1],body:{nope:true}})).status,400);
   // Searches: 20 per actor; another streamer and the operator still search.
   assert.deepEqual(await statuses(21,()=>call('/api/trading/streamer/search?q=SOL',{token:tokens[0]})),[...Array(20).fill(200),429]);
   const limited=await call('/api/trading/streamer/search?q=SOL',{token:tokens[0]});
   assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'60');
   assert.equal((await call('/api/trading/operator/search?q=SOL',{cookie})).status,200);
   assert.equal((await call('/api/trading/streamer/search?q=SOL',{token:tokens[1]})).status,200);
   // The namespace allows 60 a minute in total: alpha 20 + operator 1 + bravo 1, then bravo 19 more and charlie 19 reach it.
   assert.deepEqual(new Set(await statuses(19,()=>call('/api/trading/streamer/search?q=SOL',{token:tokens[1]}))),new Set([200]));
   assert.deepEqual(new Set(await statuses(19,()=>call('/api/trading/streamer/search?q=SOL',{token:tokens[2]}))),new Set([200]));
   assert.equal((await call('/api/trading/operator/search?q=SOL',{cookie})).status,429);
  });
 });
});

test('the operator password shares its attempts with the LoL operator',sqlOptions,async()=>{
 await withDatabase(async database=>{
  await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true',PLOT_LOL_CREATION_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),fixtureProvider(),{tradingSources:sources().sources}),async base=>{
   const call=caller(base);
   for(let attempt=0;attempt<5;attempt++){
    assert.equal((await call('/api/trading/operator/session',{body:{password:'wrong'}})).status,401);
    assert.equal((await call('/api/lol/session',{body:{password:'wrong'}})).status,401);
   }
   const blocked=await call('/api/trading/operator/session',{body:{password:'fixture-password'}});
   assert.equal(blocked.status,429);assert.equal(blocked.headers.get('retry-after'),'60');
   assert.equal((await call('/api/lol/session',{body:{password:'fixture-password'}})).status,429);
  });
 });
});

test('the operator cookie is HttpOnly, Secure and strict, expires, and only takes its own signature',sqlOptions,async()=>{
 await withDatabase(async database=>{
  await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true',PLOT_LOL_CREATION_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),fixtureProvider(),{tradingSources:sources().sources}),async base=>{
   const call=caller(base);
   const login=await call('/api/trading/operator/session',{body:{password:'fixture-password'}});
   const header=login.headers.get('set-cookie')!;
   for(const part of [/HttpOnly/i,/;\s*Secure/i,/SameSite=Strict/i,/Path=\/api\/trading\/operator/,/Max-Age=28800/])assert.match(header,part);
   const good=header.split(';')[0];
   assert.equal((await call('/api/trading/operator/channels',{cookie:good})).status,200);
   const sign=(tag:string,expires:number)=>`${expires}.${createHmac('sha256','fixture-password').update(JSON.stringify([tag,database.namespace,String(expires)])).digest('base64url')}`;
   const now=Date.now();
   assert.equal((await call('/api/trading/operator/channels',{cookie:`plot_trading_operator=${sign('plot-trading-operator',now+60_000)}`})).status,200,'a hand-made cookie with the right tag is accepted');
   assert.equal((await call('/api/trading/operator/channels',{cookie:`plot_trading_operator=${sign('plot-lol-operator',now+60_000)}`})).status,401,'a LoL signature under the trading name');
   assert.equal((await call('/api/trading/operator/channels',{cookie:`plot_trading_operator=${sign('plot-trading-operator',now-1_000)}`})).status,401,'expired');
   assert.equal((await call('/api/trading/operator/channels',{cookie:`plot_trading_operator=${sign('plot-trading-operator',now+9*60*60_000)}`})).status,401,'longer than a session');
   // A real LoL session does not open trading, and the trading one does not open LoL.
   const lol=await call('/api/lol/session',{body:{password:'fixture-password'}});
   const lolCookie=lol.headers.get('set-cookie')!.split(';')[0];
   assert.equal((await call('/api/trading/operator/channels',{cookie:lolCookie})).status,401);
   assert.equal((await call('/api/trading/operator/channels',{cookie:lolCookie.replace('plot_lol_operator','plot_trading_operator')})).status,401);
   assert.equal((await call('/api/lol/channels',{cookie:good.replace('plot_trading_operator','plot_lol_operator')})).status,401);
  });
 });
});

test('an unexpected failure answers a generic 500 and a Twitch failure a 400, never the internal message',sqlOptions,async()=>{
 await withDatabase(async database=>{
  const broken=Object.assign(Object.create(sources().sources.coingecko),{searchCoins:async()=>{throw new TypeError('internal detail /srv/secret');}});
  const stream={info:async()=>{throw new Error('No pudimos consultar Twitch.');}};
  const errors:unknown[][]=[];const original=console.error;console.error=(...args:unknown[])=>{errors.push(args);};
  try{
   await withServer(cloudApp(database,env({PLOT_TRADING_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-password'}),undefined,{tradingSources:{coingecko:broken,stream}}),async base=>{
    const call=caller(base),cookie=await operatorCookie(call);
    const failed=await call('/api/trading/operator/search?q=SOL',{cookie});
    assert.equal(failed.status,500);
    const body=await failed.text();
    assert.equal(body.includes('internal detail'),false);
    assert.deepEqual(JSON.parse(body),{error:'Trading is not available right now.'});
    const twitch=await call('/api/trading/operator/channels/unknown_channel',{cookie});
    assert.equal(twitch.status,400);
    assert.deepEqual(await twitch.json(),{error:'Could not verify the Twitch channel @unknown_channel.'});
   });
  }finally{console.error=original;}
  assert.equal(errors.length,1);
 });
});
void fixtureTwitchStream;
