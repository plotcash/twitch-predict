import {test,expect,type Page} from '@playwright/test';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {mkdirSync,writeFileSync} from 'node:fs';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';
import {CoinGeckoClient} from '../src/coingecko/client.js';
import {cloudApp} from '../src/cloud/app.js';
import {TradingChannels} from '../src/cloud/trading-channels.js';
import {TradingCreation} from '../src/cloud/trading-creation.js';
import {DATA_DELAY_MS,TradingResolution} from '../src/cloud/trading-resolution.js';
import {testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';
import {fixtureTradingSources} from './fixtures/trading.js';
import {FIVE,MINUTE,seriesFetch} from './fixtures/trading-series.js';

const KEY='CG-e2e-secret-key-0123456789abcdef0123456789';
const OUT='test-results/issue-202';
const utc=(at:number)=>new Date(at).toISOString().slice(11,16);
const noOverflow=(page:Page)=>page.locator('.phone-content').evaluate(node=>node.scrollWidth-node.clientWidth);

/**
 * #202 end to end: the creation worker opens an automatic SOL market, the resolution worker reads its start price
 * from a CoinGecko stub over real HTTP once the source published it, the public market API returns it in
 * `trading.reference` while the market is still open, and the card shows it at 360 px (and fits 320 px).
 */
test('an open trading market shows its reference price as soon as the window start point exists',async({page})=>{
 test.skip(!testDatabaseUrl,'needs PLOT_TEST_DATABASE_URL');
 mkdirSync(OUT,{recursive:true});
 await withDatabase(async database=>{
  let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
  const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE;
  const {fetchImpl}=seriesFetch({clock:()=>clock,price:at=>at===windowStart?59.55:59.5+((at/FIVE)%3)/20});
  const stub=createServer(async(req,res)=>{
   const url=new URL(req.url!,'http://stub');
   if(req.headers['x-cg-demo-api-key']!==KEY){res.writeHead(401).end('{}');return;}
   const answer=await fetchImpl(`https://api.coingecko.com${url.pathname}${url.search}`);
   res.writeHead(answer.status,{'content-type':'application/json'}).end(await answer.text());
  });
  await new Promise<void>(resolve=>stub.listen(0,'127.0.0.1',resolve));
  const coingecko=new CoinGeckoClient({config:{apiKey:KEY,plan:'demo',baseUrl:`http://127.0.0.1:${(stub.address() as AddressInfo).port}/api/v3`,keyHeader:'x-cg-demo-api-key',rpm:30},ttlMs:0});
  const {sources}=fixtureTradingSources();
  const live={info:async(login:string)=>({login,id:'456',displayName:'Other',live:true})};
  const provider=fixtureProvider();
  const app=createServer(cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl!,PLOT_TRADING_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-master-password'},
   fixtureProvider({config:{...provider.config,id:'solana-devnet'},marketIdentity:(broadcaster:string,prediction:string)=>createHash('sha256').update(`${broadcaster}:${prediction}`).digest('hex')}),{tradingSources:sources}));
  const offApp=createServer(cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl!,PLOT_TRADING_ENABLED:'false',PLOT_LOL_OPERATOR_PASSWORD:'fixture-master-password'},
   fixtureProvider({config:{...provider.config,id:'solana-devnet'}}),{tradingSources:sources}));
  await new Promise<void>(resolve=>app.listen(0,'127.0.0.1',resolve));
  await new Promise<void>(resolve=>offApp.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(app.address() as AddressInfo).port}`,offBase=`http://127.0.0.1:${(offApp.address() as AddressInfo).port}`;
  try{
   const login=await fetch(base+'/api/trading/operator/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'fixture-master-password'})});
   const cookie=login.headers.get('set-cookie')!.split(';')[0];
   const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)});
   expect((await post('/api/trading/operator/channels/other_streamer/asset',{ref:{kind:'coin',coingeckoId:'solana'}})).status).toBe(200);
   expect((await post('/api/trading/operator/channels/other_streamer/settings',{settings:{autoOpen:true,templates:['direction'],windowMinutes:15,cadenceMinutes:20,betSeconds:180},revision:1})).status).toBe(200);
   await new TradingCreation(database,{channels:new TradingChannels(database,sources),sources:{coingecko,stream:live},operatorWallet:'11111111111111111111111111111112',providerId:'solana-devnet',now:()=>clock}).tick(async()=>true);
   const marketsOf=async()=>(await (await fetch(base+'/api/plot/v1/markets?plotBroadcaster=456')).json()).markets;
   expect((await marketsOf())[0].trading.reference).toBeNull();

   const resolution=new TradingResolution(database,{coingecko},{now:()=>clock,coinGecko:coingecko});
   clock=windowStart+DATA_DELAY_MS.coingecko_market_chart;
   const recorded=await resolution.recordReferences();
   expect(recorded.length).toBe(1);
   await new Promise(resolve=>setTimeout(resolve,1100));
   const [market]=await marketsOf();
   expect(market.twitchStatus).toBe('open');
   expect(market.trading.evidence).toBeNull();
   expect(market.trading.reference).toMatchObject({at:windowStart,price:59.55,source:'coingecko_market_chart',request:{endpoint:'/coins/solana/market_chart/range',plan:'demo'}});
   expect(market.trading.reference.request.url).not.toContain(KEY);
   // Flag off: the stored reference is not published.
   const offMarket=(await (await fetch(offBase+'/api/plot/v1/markets?plotBroadcaster=456')).json()).markets[0];
   expect([offMarket.trading.reference,offMarket.trading.evidence]).toEqual([null,null]);
   expect(JSON.stringify(market)).not.toContain(KEY);
   writeFileSync(`${OUT}/open-market-reference.json`,JSON.stringify(market.trading,null,1));

   // The API's trading payload on the card, with the browser clock inside the window. The chain fields come from the
   // market-view worker and the fixture provider's identity is not a hash, so the card gets a sample open pool and identity.
   const card={...market,marketIdentity:'c'.repeat(64),chainStatus:'open',treasuryBps:200,streamerBps:200,options:market.options.map((option:Record<string,unknown>,optionIndex:number)=>({...option,optionIndex,stake:'100'}))};
   const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
   const wallet=Keypair.generate().publicKey.toBase58();
   const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
   await page.clock.setFixedTime(clock);
   await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
   await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/plot-test-harness.js"></script>'}));
   await page.route('**/api/plot/v1/**',route=>route.fulfill({json:new URL(route.request().url()).pathname.endsWith('/account')?{wallet,balance:'900',readStatus:'finalized',positions:[]}:{markets:[card]}}));
   await page.route('**/api/trading/*/context',route=>route.fulfill({status:404,json:{error:'not_found'}}));
   await page.setViewportSize({width:360,height:900});
   await page.goto(`/plot-test-harness?wallet=${wallet}`);
   const info=page.locator('.phone-market',{hasText:market.title}).getByRole('region',{name:'How this market is decided'});
   await expect(info).toContainText(`Reference price$59.55 USDat ${utc(windowStart)} UTC`);
   await expect(info).not.toContainText('Shown once the source publishes it');
   await expect(info.getByRole('link',{name:'CoinGecko'})).toHaveAttribute('href','https://www.coingecko.com');
   expect(await noOverflow(page)).toBe(0);
   await info.screenshot({path:`${OUT}/open-reference-360.png`});
   await page.setViewportSize({width:320,height:900});
   expect(await noOverflow(page)).toBe(0);
   await info.screenshot({path:`${OUT}/open-reference-320.png`});
   expect(errors).toEqual([]);
  }finally{
   await new Promise<void>(resolve=>app.close(()=>resolve()));
   await new Promise<void>(resolve=>offApp.close(()=>resolve()));
   await new Promise<void>(resolve=>stub.close(()=>resolve()));
  }
 });
});
