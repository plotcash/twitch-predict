import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CoinGeckoClient,type CoinGeckoResult} from '../src/coingecko/client.js';
import {coingeckoConfig,DEFAULT_PUBLIC_RPM,DEFAULT_RPM} from '../src/coingecko/config.js';

const fixture=(name:string)=>JSON.parse(readFileSync(new URL(`./fixtures/coingecko/${name}.json`,import.meta.url),'utf8'));
const KEY='CG-test-secret-key-0123456789abcdef0123456789';
const SOL='So11111111111111111111111111111111111111112';
const ORCA='Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';

type Call={url:URL;headers:Record<string,string>};
type Reply={status?:number;body?:unknown;text?:string;headers?:Record<string,string>;error?:Error;delayMs?:number};

function setup(reply:Reply|((call:Call)=>Reply)=({body:{}}),options:{env?:Record<string,string>;clock?:{now:number};timeoutMs?:number;ttlMs?:number}={}){
 const calls:Call[]=[];
 const logs:string[]=[];
 const clock=options.clock??{now:1_800_000_000_000};
 const fetchImpl=(async(input:string|URL|Request,init?:RequestInit)=>{
  const call={url:new URL(String(input)),headers:{...(init?.headers as Record<string,string>)}};
  calls.push(call);
  const r=typeof reply==='function'?reply(call):reply;
  if(r.delayMs)await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,r.delayMs);init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(init.signal!.reason)})});
  if(r.error)throw r.error;
  return new Response(r.text??JSON.stringify(r.body),{status:r.status??200,headers:r.headers});
 }) as typeof fetch;
 const env={COINGECKO_API_KEY:KEY,COINGECKO_API_PLAN:'demo',...options.env};
 const client=new CoinGeckoClient({config:coingeckoConfig(env),fetch:fetchImpl,now:()=>clock.now,timeoutMs:options.timeoutMs,ttlMs:options.ttlMs,log:m=>logs.push(m)});
 return {client,calls,logs,clock};
}

function failure(result:CoinGeckoResult<unknown>){
 assert.equal(result.ok,false);
 return result as Extract<CoinGeckoResult<unknown>,{ok:false}>;
}
function success<T>(result:CoinGeckoResult<T>){
 assert.equal(result.ok,true,JSON.stringify(result));
 return result as Extract<CoinGeckoResult<T>,{ok:true}>;
}

test('config picks the base URL and key header from the plan',()=>{
 const demo=coingeckoConfig({COINGECKO_API_KEY:` ${KEY} `,COINGECKO_API_PLAN:'demo'});
 assert.deepEqual([demo.baseUrl,demo.keyHeader,demo.apiKey,demo.rpm],['https://api.coingecko.com/api/v3','x-cg-demo-api-key',KEY,DEFAULT_RPM]);
 const pro=coingeckoConfig({COINGECKO_API_KEY:KEY,COINGECKO_API_PLAN:'PRO',COINGECKO_RPM:'400'});
 assert.deepEqual([pro.plan,pro.baseUrl,pro.keyHeader,pro.rpm],['pro','https://pro-api.coingecko.com/api/v3','x-cg-pro-api-key',400]);
 const unset=coingeckoConfig({});
 assert.deepEqual([unset.plan,unset.apiKey,unset.rpm],['demo',undefined,30]);
 assert.equal(coingeckoConfig({COINGECKO_RPM:'-3'}).rpm,30);
 assert.equal(coingeckoConfig({COINGECKO_API_KEY:'  '}).apiKey,undefined);
});

test('.env.example lists its variables without a value',()=>{
 const lines=readFileSync(new URL('../.env.example',import.meta.url),'utf8').split('\n');
 for(const name of ['COINGECKO_API_KEY','COINGECKO_API_PLAN','COINGECKO_RPM'])assert.ok(lines.includes(`${name}=`),name);
});

test('without a key every call reports not_configured and never reaches the network',async()=>{
 const {client,calls}=setup({body:{}},{env:{COINGECKO_API_KEY:''}});
 const results=await Promise.all([
  client.simplePrice('solana'),client.marketChartRange('solana',0,1),client.coinMarket('solana'),client.searchCoins('sol'),client.searchPools('SOL'),
  client.token(SOL),client.tokenPools(SOL),client.tokenInfo(SOL),client.pool(ORCA),client.poolOhlcvMinute(ORCA),client.poolTrades(ORCA),client.trendingPools(),
  client.simplePrice('not a coin'),client.pool('bad address'),
 ]);
 for(const result of results)assert.equal(failure(result).reason,'not_configured');
 assert.equal(calls.length,0);
 assert.equal(client.configured,false);
});

test('the public plan needs no key: api.coingecko.com without a key header, GeckoTerminal for on-chain, 10 calls per minute',async()=>{
 const config=coingeckoConfig({COINGECKO_API_PLAN:' Public ',COINGECKO_API_KEY:KEY});
 assert.deepEqual([config.plan,config.apiKey,config.keyHeader,config.baseUrl,config.onchainBaseUrl,config.rpm],['public',undefined,null,'https://api.coingecko.com/api/v3','https://api.geckoterminal.com/api/v2',DEFAULT_PUBLIC_RPM]);
 assert.equal(DEFAULT_PUBLIC_RPM,10);
 assert.equal(coingeckoConfig({COINGECKO_API_PLAN:'public',COINGECKO_RPM:'25'}).rpm,25);
 const {client,calls}=setup(call=>({body:call.url.pathname.endsWith('/market_chart/range')?fixture('market-chart-range'):fixture('onchain-ohlcv-minute')}),{env:{COINGECKO_API_PLAN:'public'}});
 assert.equal(client.configured,true);
 const chart=success(await client.marketChartRange('solana',1796792700000,1796796000000));
 assert.equal(chart.data.length,12);
 const candles=success(await client.poolOhlcvMinute(ORCA,{aggregate:1,limit:5,token:SOL}));
 assert.ok(candles.data.length>0);
 assert.deepEqual(calls.map(call=>call.url.origin+call.url.pathname),['https://api.coingecko.com/api/v3/coins/solana/market_chart/range',`https://api.geckoterminal.com/api/v2/networks/solana/pools/${ORCA}/ohlcv/minute`]);
 assert.equal(calls[1].url.searchParams.get('token'),SOL);
 for(const call of calls){
  assert.deepEqual(Object.keys(call.headers),['accept'],'no key header, even with COINGECKO_API_KEY set');
  assert.ok(!call.url.href.includes(KEY));
 }
 // Evidence keeps CoinGecko's endpoint path; GeckoTerminal serves the same body under the same path minus /onchain.
 assert.equal(candles.request.endpoint,`/onchain/networks/solana/pools/${ORCA}/ohlcv/minute`);
});

test('the public plan keeps the local rate limit, the backoff after a 429 and the cache',async()=>{
 const {client,calls,clock}=setup(call=>call.url.searchParams.get('ids')==='busy'?{status:429,body:{status:{error_code:429,error_message:'Throttled'}},headers:{'retry-after':'30'}}:{body:fixture('simple-price')},{env:{COINGECKO_API_PLAN:'public'}});
 success(await client.simplePrice('solana'));
 assert.equal(success(await client.simplePrice('solana')).cached,true);
 assert.equal(calls.length,1);
 assert.equal(failure(await client.simplePrice('busy')).reason,'rate_limited');
 assert.equal(failure(await client.simplePrice('bitcoin')).reason,'rate_limited','blocked until Retry-After');
 assert.equal(calls.length,2);
 clock.now+=31_000;
 for(let i=0;i<8;i++)await client.simplePrice(`coin-${i}`);
 const limited=failure(await client.simplePrice('one-too-many'));
 assert.deepEqual([limited.reason,calls.length],['rate_limited',10]);
 assert.match(limited.message,/local limit of 10 calls per minute/);
});

test('without a key and without the public plan nothing changes: not_configured',async()=>{
 for(const plan of ['','demo','pro','publico']){
  const {client,calls}=setup({body:{}},{env:{COINGECKO_API_KEY:'',COINGECKO_API_PLAN:plan}});
  assert.equal(failure(await client.simplePrice('solana')).reason,'not_configured',plan);
  assert.equal(calls.length,0);
 }
});

test('simplePrice hits the demo endpoint with the demo header and parses the recorded body',async()=>{
 const {client,calls}=setup({body:fixture('simple-price')});
 const result=success(await client.simplePrice('solana'));
 assert.deepEqual(result.data,{price:59.56,change24hPct:-0.5044004915056162,lastUpdatedAt:1796796089});
 assert.deepEqual(result.request,{endpoint:'/simple/price',params:{ids:'solana',vs_currencies:'usd',include_24hr_change:'true',include_last_updated_at:'true'}});
 assert.equal(calls.length,1);
 assert.equal(calls[0].url.origin+calls[0].url.pathname,'https://api.coingecko.com/api/v3/simple/price');
 assert.equal(calls[0].url.searchParams.get('include_24hr_change'),'true');
 assert.equal(calls[0].url.searchParams.get('include_last_updated_at'),'true');
 assert.equal(calls[0].headers['x-cg-demo-api-key'],KEY);
 assert.equal(calls[0].url.href.includes(KEY),false);
 assert.equal(JSON.stringify(result.request).includes(KEY),false);
});

test('the pro plan uses the pro host and header',async()=>{
 const {client,calls}=setup({body:fixture('simple-price')},{env:{COINGECKO_API_PLAN:'pro'}});
 success(await client.simplePrice('solana'));
 assert.equal(calls[0].url.origin,'https://pro-api.coingecko.com');
 assert.equal(calls[0].headers['x-cg-pro-api-key'],KEY);
 assert.equal(calls[0].headers['x-cg-demo-api-key'],undefined);
});

test('an id that CoinGecko does not return is not_found',async()=>{
 const {client}=setup({body:{}});
 assert.equal(failure(await client.simplePrice('nothing')).reason,'not_found');
 const markets=setup({body:[]});
 assert.equal(failure(await markets.client.coinMarket('nothing')).reason,'not_found');
});

test('marketChartRange returns 5-minute price points with their source',async()=>{
 const {client,calls}=setup({body:fixture('market-chart-range')});
 const result=success(await client.marketChartRange('solana',1796792700_000,1796796000_000));
 assert.equal(result.data.length,12);
 assert.deepEqual(result.data[0],{at:1796792700000,price:59.47786863813323,source:'coingecko_market_chart'});
 assert.ok(result.data.every(p=>p.at%300_000===0));
 assert.equal(calls[0].url.pathname,'/api/v3/coins/solana/market_chart/range');
 assert.deepEqual([calls[0].url.searchParams.get('vs_currency'),calls[0].url.searchParams.get('from'),calls[0].url.searchParams.get('to')],['usd','1796792700','1796796000']);
 assert.equal(failure(await client.marketChartRange('solana',10,10)).reason,'not_found');
});

test('coin markets, search and on-chain endpoints parse the recorded bodies',async()=>{
 const markets=success(await setup({body:fixture('coins-markets')}).client.coinMarket('solana'));
 assert.deepEqual([markets.data.id,markets.data.priceUsd,markets.data.marketCapRank,markets.data.change24hPct],['solana',59.55,7,-0.5044]);

 const search=success(await setup({body:fixture('search')}).client.searchCoins(' solana '));
 assert.equal(search.data[0].id,'solana');
 assert.deepEqual(search.request.params,{query:'solana'});

 const pools=setup({body:fixture('onchain-search-pools')});
 const found=success(await pools.client.searchPools('SOL USDC'));
 assert.equal(pools.calls[0].url.pathname,'/api/v3/onchain/search/pools');
 assert.equal(pools.calls[0].url.searchParams.get('network'),'solana');
 const orca=found.data.find(p=>p.address===ORCA)!;
 assert.equal(orca.dex,'orca');
 assert.equal(orca.baseToken,SOL);
 assert.equal(typeof orca.priceUsd,'number');
 assert.equal(typeof orca.reserveInUsd,'number');
 assert.ok(orca.transactions.h1.uniqueTraders>0);

 const token=success(await setup({body:fixture('onchain-token')}).client.token(SOL));
 assert.deepEqual([token.data.symbol,token.data.coingeckoCoinId,typeof token.data.totalReserveUsd,typeof token.data.priceUsd],['SOL','wrapped-solana','number','number']);

 const info=success(await setup({body:fixture('onchain-token-info')}).client.tokenInfo(SOL));
 assert.deepEqual([info.data.mintAuthority,info.data.freezeAuthority,info.data.isHoneypot,info.data.gtVerified],['no','no','unknown',true]);
 assert.equal(typeof info.data.gtScore,'number');
 assert.equal(info.data.top10HoldersPct,59.3687);

 const single=setup({body:fixture('onchain-pool')});
 const pool=success(await single.client.pool(ORCA));
 assert.equal(single.calls[0].url.pathname,`/api/v3/onchain/networks/solana/pools/${ORCA}`);
 assert.equal(pool.data.address,ORCA);

 const trending=success(await setup({body:fixture('onchain-trending-pools')}).client.trendingPools());
 assert.ok(trending.data.length>0);
});

test('tokenPools prices the token whichever side of the pair it is on',async()=>{
 const {client,calls}=setup({body:fixture('onchain-token-pools')});
 const pools=success(await client.tokenPools(SOL)).data;
 assert.equal(calls[0].url.pathname,`/api/v3/onchain/networks/solana/tokens/${SOL}/pools`);
 const monero=pools.filter(p=>p.name==='MONERO / SOL');
 assert.ok(monero.length>0);
 assert.ok(monero.every(p=>p.quoteToken===SOL&&p.priceUsd!>50&&p.priceUsd!<70));
});

test('poolOhlcvMinute sends aggregate, before_timestamp and limit and returns candles in milliseconds',async()=>{
 const {client,calls}=setup({body:fixture('onchain-ohlcv-minute')});
 const result=success(await client.poolOhlcvMinute(ORCA,{aggregate:5,beforeTimestamp:1796796300,limit:6}));
 const {url}=calls[0];
 assert.equal(url.pathname,`/api/v3/onchain/networks/solana/pools/${ORCA}/ohlcv/minute`);
 assert.deepEqual(['aggregate','before_timestamp','limit','currency','token'].map(k=>url.searchParams.get(k)),['5','1796796300','6','usd','base']);
 assert.equal(result.data.length,6);
 assert.deepEqual(result.data[0],{at:1796796000_000,open:59.525880943501164,high:59.544086787260895,low:59.525208157834726,close:59.542665135027235,volume:75685.82460292256});
 for(const bad of [{aggregate:2 as 1},{limit:0},{limit:1001},{beforeTimestamp:-1},{beforeTimestamp:1.5}]){
  assert.equal(failure(await client.poolOhlcvMinute(ORCA,bad)).reason,'not_found');
 }
 assert.equal(calls.length,1);
});

test('poolOhlcvMinute asks for the candles of the traded mint, also when it is the quote side',async()=>{
 const quoteSide=fixture('onchain-token-pools').data.find((p:{attributes:{name:string}})=>p.attributes.name==='MONERO / SOL').attributes.address as string;
 const {client,calls}=setup({body:fixture('onchain-ohlcv-minute')});
 success(await client.poolOhlcvMinute(quoteSide,{aggregate:5,token:SOL}));
 success(await client.poolOhlcvMinute(quoteSide,{aggregate:5,token:'quote'}));
 success(await client.poolOhlcvMinute(quoteSide,{aggregate:5}));
 assert.deepEqual(calls.map(call=>call.url.searchParams.get('token')),[SOL,'quote','base']);
 assert.equal(failure(await client.poolOhlcvMinute(quoteSide,{token:'not a mint'})).reason,'not_found');
 assert.equal(failure(await client.poolOhlcvMinute(quoteSide,{token:'ba/se'})).reason,'not_found');
 assert.equal(calls.length,3);
});

test('poolTrades parses buys and sells',async()=>{
 const trades=success(await setup({body:fixture('onchain-trades')}).client.poolTrades(ORCA)).data;
 assert.ok(trades.length>0);
 assert.ok(trades.every(t=>(t.kind==='buy'||t.kind==='sell')&&Number.isFinite(t.at)&&t.volumeUsd>=0));
});

test('inputs are validated before any request',async()=>{
 const {client,calls}=setup({body:{}});
 const results=await Promise.all([client.simplePrice('../etc'),client.simplePrice(''),client.coinMarket('A B'),client.searchCoins('  '),client.searchPools('x'.repeat(65)),client.token('short'),client.pool(`${ORCA}/trades`),client.poolTrades('0OIl')]);
 for(const result of results)assert.equal(failure(result).reason,'not_found');
 assert.equal(calls.length,0);
});

test('HTTP statuses map to typed errors',async()=>{
 const table:[number,unknown,string][]=[
  [429,{status:{error_code:429,error_message:'You exceeded the Rate Limit'}},'rate_limited'],
  [401,{status:{error_code:10002,error_message:'API Key Missing'}},'plan_restricted'],
  [403,{status:{error_code:10005,error_message:'You may not have access to this endpoint'}},'plan_restricted'],
  [400,{status:{error_code:10011,error_message:'Pro API key used on the public API'}},'plan_restricted'],
  [404,{error:'coin not found'},'not_found'],
  [500,{error:'boom'},'upstream'],
  [503,undefined,'upstream'],
  [400,{error:'bad parameters'},'upstream'],
 ];
 for(const [status,body,reason] of table){
  const {client}=setup({status,body});
  const result=failure(await client.simplePrice('solana'));
  assert.equal(result.reason,reason,String(status));
  assert.equal(result.status,status);
  assert.equal(result.request.endpoint,'/simple/price');
 }
});

test('network failures, timeouts and malformed bodies never throw',async()=>{
 const down=failure(await setup({error:new TypeError('fetch failed')}).client.simplePrice('solana'));
 assert.equal(down.reason,'upstream');
 const slow=failure(await setup({delayMs:2000,body:{}},{timeoutMs:20}).client.simplePrice('solana'));
 assert.equal(slow.reason,'upstream');
 assert.match(slow.message,/timed out/);
 assert.equal(failure(await setup({text:'<html>oops</html>'}).client.simplePrice('solana')).reason,'invalid_response');
 assert.equal(failure(await setup({text:''}).client.simplePrice('solana')).reason,'invalid_response');
 assert.equal(failure(await setup({body:{solana:{usd:'59'}}}).client.simplePrice('solana')).reason,'invalid_response');
 const bad=failure(await setup({body:{prices:[[1,'x']]}}).client.marketChartRange('solana',0,1000));
 assert.equal(bad.reason,'invalid_response');
 assert.equal(failure(await setup({body:{data:[{attributes:{}}]}}).client.searchPools('SOL')).reason,'invalid_response');
});

test('errors and logs never carry the key',async()=>{
 const leaks=[
  {error:new Error(`connect failed for https://api.coingecko.com/api/v3/simple/price?x_cg_demo_api_key=${KEY} using ${KEY}`)},
  {status:400,body:{error:`bad key ${KEY}`}},
  {status:401,body:{status:{error_code:10002,error_message:`Invalid x-cg-demo-api-key: ${KEY}`}}},
 ];
 for(const reply of leaks){
  const {client,logs}=setup(reply);
  const result=failure(await client.simplePrice('solana'));
  const everything=JSON.stringify(result)+logs.join('\n');
  assert.equal(everything.includes(KEY),false,everything);
  assert.ok(logs.length>0);
 }
});

test('responses are cached by URL for the TTL',async()=>{
 const {client,calls,clock}=setup({body:fixture('simple-price')},{ttlMs:30_000});
 const first=success(await client.simplePrice('solana'));
 assert.equal(first.cached,false);
 const second=success(await client.simplePrice('solana'));
 assert.equal(second.cached,true);
 assert.equal(second.fetchedAt,first.fetchedAt);
 assert.equal(calls.length,1);
 second.data.price=1;
 assert.equal(success(await client.simplePrice('solana')).data.price,59.56);
 await client.coinMarket('solana');
 assert.equal(calls.length,2);
 clock.now+=30_001;
 assert.equal(success(await client.simplePrice('solana')).cached,false);
 assert.equal(calls.length,3);
});

test('coinMarket and coinMarkets share a URL but not a cache entry',async()=>{
 const {client,calls}=setup({body:fixture('coins-markets')});
 const list=success(await client.coinMarkets(['solana']));
 assert.ok(Array.isArray(list.data));
 const one=success(await client.coinMarket('solana'));
 assert.equal(Array.isArray(one.data),false);
 assert.equal(one.data.id,'solana');
 assert.equal(success(await client.coinMarkets(['solana'])).cached,true);
 assert.equal(success(await client.coinMarket('solana')).cached,true);
 assert.equal(calls.length,2);
});

test('errors are not cached',async()=>{
 let n=0;
 const {client,calls,clock}=setup(()=>n++===0?{status:404,body:{}}:{body:fixture('simple-price')});
 assert.equal(failure(await client.simplePrice('solana')).reason,'not_found');
 clock.now+=1;
 success(await client.simplePrice('solana'));
 assert.equal(calls.length,2);
});

test('a 5xx makes every call back off for a few seconds instead of hitting CoinGecko again',async()=>{
 let down=true;
 const {client,calls,clock}=setup(()=>down?{status:503,body:{}}:{body:fixture('simple-price')});
 assert.equal(failure(await client.simplePrice('solana')).reason,'upstream');
 clock.now+=2_000;
 const blocked=failure(await client.coinMarket('solana'));
 assert.deepEqual([blocked.reason,blocked.retryAfterMs],['upstream',3_000]);
 assert.equal(calls.length,1);
 clock.now+=3_000;
 down=false;
 success(await client.simplePrice('solana'));
 assert.equal(calls.length,2);
 const quiet=setup({status:404,body:{}});
 await quiet.client.simplePrice('solana');
 await quiet.client.coinMarket('solana');
 assert.equal(quiet.calls.length,2);
});

test('cached answers are still served during a 5xx backoff',async()=>{
 let n=0;
 const {client,calls,clock}=setup(()=>n++===0?{body:fixture('simple-price')}:{status:500,body:{}});
 success(await client.simplePrice('solana'));
 failure(await client.coinMarket('solana'));
 clock.now+=1_000;
 assert.equal(success(await client.simplePrice('solana')).cached,true);
 assert.equal(calls.length,2);
});

test('concurrent identical calls share one request',async()=>{
 const {client,calls}=setup({body:fixture('simple-price'),delayMs:20});
 const results=await Promise.all([client.simplePrice('solana'),client.simplePrice('solana'),client.simplePrice('solana')]);
 assert.equal(calls.length,1);
 for(const result of results)assert.equal(success(result).data.price,59.56);
 const failing=setup({status:500,body:{},delayMs:20});
 const failed=await Promise.all([failing.client.simplePrice('solana'),failing.client.simplePrice('solana')]);
 assert.equal(failing.calls.length,1);
 for(const result of failed)assert.equal(failure(result).reason,'upstream');
});

test('the per-process rate limit is configurable and slides over a minute',async()=>{
 const {client,calls,clock}=setup(({url})=>({body:{[url.searchParams.get('ids')!]:{usd:1}}}),{env:{COINGECKO_RPM:'3'}});
 for(const id of ['a','b','c'])success(await client.simplePrice(id));
 const limited=failure(await client.simplePrice('d'));
 assert.equal(limited.reason,'rate_limited');
 assert.equal(limited.retryAfterMs,60_000);
 assert.equal(calls.length,3);
 success(await client.simplePrice('a'));
 assert.equal(calls.length,3);
 clock.now+=60_000;
 success(await client.simplePrice('d'));
 assert.equal(calls.length,4);
});

test('the default limit is 30 calls per minute',async()=>{
 const {client,calls}=setup(({url})=>({body:{[url.searchParams.get('ids')!]:{usd:1}}}));
 for(let i=0;i<30;i++)success(await client.simplePrice(`coin-${i}`));
 assert.equal(failure(await client.simplePrice('coin-30')).reason,'rate_limited');
 assert.equal(calls.length,30);
});

test('after an upstream 429 the client stops calling until Retry-After passes',async()=>{
 let limited=true;
 const {client,calls,clock}=setup(()=>limited?{status:429,body:{},headers:{'retry-after':'20'}}:{body:fixture('simple-price')});
 const first=failure(await client.simplePrice('solana'));
 assert.deepEqual([first.reason,first.retryAfterMs],['rate_limited',20_000]);
 clock.now+=5_000;
 const second=failure(await client.coinMarket('solana'));
 assert.deepEqual([second.reason,second.retryAfterMs],['rate_limited',15_000]);
 assert.equal(calls.length,1);
 clock.now+=15_000;
 limited=false;
 success(await client.simplePrice('solana'));
 assert.equal(calls.length,2);
});
