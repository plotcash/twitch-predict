import {test,expect} from '@playwright/test';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {readFileSync} from 'node:fs';
import {CoinGeckoClient} from '../src/coingecko/client.js';
import {pickReferencePool} from '../src/trading/stats.js';

const fixture=(name:string)=>readFileSync(new URL(`./fixtures/coingecko/${name}.json`,import.meta.url),'utf8');
const KEY='CG-e2e-secret-key-0123456789abcdef0123456789';
const SOL='So11111111111111111111111111111111111111112';
const ORCA='Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';

let server:Server;
let baseUrl:string;
const seen:{path:string;key:string|undefined}[]=[];

test.beforeAll(async()=>{
 server=createServer((req,res)=>{
  const url=new URL(req.url!,'http://stub');
  seen.push({path:url.pathname+url.search,key:req.headers['x-cg-demo-api-key'] as string|undefined});
  const routes:Record<string,string>={
   '/api/v3/simple/price':'simple-price',
   '/api/v3/coins/solana/market_chart/range':'market-chart-range',
   '/api/v3/onchain/search/pools':'onchain-search-pools-sol-spam',
   [`/api/v3/onchain/networks/solana/pools/${ORCA}/ohlcv/minute`]:'onchain-ohlcv-minute',
  };
  const name=routes[url.pathname];
  if(req.headers['x-cg-demo-api-key']!==KEY){res.writeHead(401).end(JSON.stringify({status:{error_code:10002,error_message:'API Key Missing'}}));return;}
  if(!name){res.writeHead(404).end(JSON.stringify({error:'not found'}));return;}
  res.writeHead(200,{'content-type':'application/json'}).end(fixture(name));
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 baseUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v3`;
});
test.afterAll(()=>new Promise<void>(resolve=>server.close(()=>resolve())));

const clientFor=(apiKey:string|undefined)=>new CoinGeckoClient({config:{apiKey,plan:'demo',baseUrl,keyHeader:'x-cg-demo-api-key',rpm:30}});

test('the client reads recorded CoinGecko responses over real HTTP and picks the real SOL pool',async()=>{
 const client=clientFor(KEY);
 const price=await client.simplePrice('solana');
 expect(price.ok&&price.data.price).toBe(59.56);
 const chart=await client.marketChartRange('solana',1796792700_000,1796796000_000);
 expect(chart.ok&&chart.data.length).toBe(12);
 const pools=await client.searchPools('SOL');
 if(!pools.ok||!price.ok)throw new Error('expected both calls to succeed');
 const reference=pickReferencePool(pools.data,price.data.price);
 expect(reference.ok&&reference.pool.address).toBe(ORCA);
 expect(seen.every(call=>call.key===KEY)).toBe(true);
 expect(seen.some(call=>call.path.includes(KEY))).toBe(false);
});

test('a missing key never reaches the network and a rejected key is a typed error',async()=>{
 const before=seen.length;
 const unconfigured=await clientFor(undefined).simplePrice('solana');
 expect(unconfigured).toMatchObject({ok:false,reason:'not_configured'});
 expect(seen.length).toBe(before);
 const wrong=await clientFor('wrong-key').tokenInfo(SOL);
 expect(wrong).toMatchObject({ok:false,reason:'plan_restricted',status:401});
 expect(JSON.stringify(wrong)).not.toContain('wrong-key');
});

test('the OHLCV request carries the mint of the traded token over the wire',async()=>{
 const client=clientFor(KEY);
 const candles=await client.poolOhlcvMinute(ORCA,{aggregate:5,limit:6,token:SOL});
 expect(candles.ok&&candles.data.length).toBe(6);
 const call=seen.filter(c=>c.path.includes('/ohlcv/minute')).at(-1)!;
 expect(new URL(call.path,'http://stub').searchParams.get('token')).toBe(SOL);
});
