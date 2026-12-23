import {expect,test,type Page} from '@playwright/test';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdirSync} from 'node:fs';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {DEFAULT_TRADING_SETTINGS,TradingChannels} from '../src/cloud/trading-channels.js';
import {TradingCreation} from '../src/cloud/trading-creation.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';
import {fixtureTradingSources} from './fixtures/trading.js';
import {FIVE,seriesCoinGecko} from './fixtures/trading-series.js';

const SHOTS='test-results/issue';
const live={info:async(login:string)=>({login,id:'123',displayName:'Streamer',live:true})};

/** Starts the app over a fixture provider; with `trading` the flag is on. */
async function serve(database:Database,trading:boolean,sources:ReturnType<typeof fixtureTradingSources>['sources']){
 const server=createServer();
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const provider=fixtureProvider();
 server.on('request',cloudApp(database,{
  AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',...(trading?{PLOT_TRADING_ENABLED:'true'}:{}),
 },fixtureProvider({config:{...provider.config,id:'solana-devnet'},marketIdentity:(broadcaster,prediction)=>createHash('sha256').update(`${broadcaster}:${prediction}`).digest('hex')}),{tradingSources:sources}));
 return {base,close:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}

async function checkLayout(page:Page,width:number){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 const box=await page.locator('.overlay-ticker').boundingBox();
 expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width);
}

test('the overlay shows the channel asset, its 24 h change in words and the trading market, and hides with trading off',async({page,browser})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 test.setTimeout(90_000);
 mkdirSync(SHOTS,{recursive:true});
 await withDatabase(async database=>{
  const {sources}=fixtureTradingSources();
  const channels=new TradingChannels(database,{...sources,stream:live});
  const identity={login:'streamer',twitchId:'123',displayName:'Streamer'};
  await channels.setTradingAsset(identity,(await channels.resolve({kind:'coin',coingeckoId:'solana'}))!,'chat');
  const channel=await channels.configure(identity,{settings:{...DEFAULT_TRADING_SETTINGS,autoOpen:true,templates:['direction']},revision:1});
  const clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
  const {client}=seriesCoinGecko({clock:()=>clock,price:()=>59.5});
  const {prediction}=await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:'11111111111111111111111111111112',providerId:'solana-devnet',now:()=>Date.now()}).create(channel);
  expect(prediction).toBeTruthy();
  await database.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) VALUES($1,'123',$2,$3::jsonb)`,
   [database.namespace,prediction,JSON.stringify({chainStatus:'open',options:[{id:'0',optionIndex:0,stake:'0'},{id:'1',optionIndex:1,stake:'0'}],streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null})]);
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));

  const on=await serve(database,true,sources);
  try{
   for(const width of [360,320]){
    await page.setViewportSize({width,height:720});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(`${on.base}/overlay/twitch/streamer`);
    const ticker=page.getByRole('region',{name:'SOL price'});
    await expect(ticker).toBeVisible();
    await expect(ticker.getByLabel('Price',{exact:true})).toHaveText('$59.55');
    await expect(ticker.getByText('Down 0.50%')).toBeVisible();
    await expect(ticker.getByText(/Will SOL close above its \d\d:\d\d UTC price at \d\d:\d\d UTC\?/)).toBeVisible();
    await expect(ticker.getByText(/Bets close in \d+:\d\d/)).toBeVisible();
    await expect(ticker.getByText('Price data by CoinGecko')).toBeVisible();
    await expect(page.getByText('Scan the QR to predict')).toBeVisible();
    await checkLayout(page,width);
    await page.screenshot({path:`${SHOTS}/overlay-ticker-${width}.png`});
   }
   // A channel that watches nothing shows no ticker.
   await page.goto(`${on.base}/overlay/twitch/other_streamer`);
   await expect(page.getByRole('heading',{name:'@other_streamer'})).toBeVisible();
   await expect(page.getByText('No predictions yet.')).toBeVisible();
   await expect(page.locator('.overlay-ticker')).toHaveCount(0);
  }finally{await on.close();}

  // /api/plot/v1/config tells the overlay whether trading is on and is served cacheable, so the flag-off server gets a
  // context of its own; only what this page asks counts.
  const offContext=await browser.newContext(),offPage=await offContext.newPage();
  const off=await serve(database,false,sources);
  try{
   const contextReads:string[]=[];
   offPage.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/trading/'))contextReads.push(request.url());});
   offPage.on('pageerror',error=>errors.push(error.message));
   await offPage.goto(`${off.base}/overlay/twitch/streamer`);
   await expect(offPage.getByRole('heading',{name:'@streamer'})).toBeVisible();
   await expect(offPage.locator('.phone-feed > *')).toHaveCount(1);
   await expect(offPage.locator('.overlay-ticker')).toHaveCount(0);
   // The details a card loads on demand are the only thing that asks for the channel context, and its title is an H2
   // with children while the card's own title is one without: this proves that module already mounted and ran.
   await expect(offPage.locator('.phone-feed h2',{hasText:'Will SOL close above its'}).first(),'the on-demand trading details are on screen')
    .toHaveText(/^Will SOL close above its \d\d:\d\d UTC price at \d\d:\d\d UTC\?$/);
   await expect(offPage.getByRole('region',{name:'How this market is decided'})).toBeVisible();
   expect(contextReads,'with the flag off the overlay asks nothing about trading').toEqual([]);
  }finally{await off.close();await offContext.close();}
  expect(errors).toEqual([]);
 });
});

test('the overlay backs off when a channel has no trading asset and resumes when one is set',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 test.setTimeout(90_000);
 await withDatabase(async database=>{
  const {sources}=fixtureTradingSources();
  const {base,close}=await serve(database,true,sources);
  try{
   const reads:string[]=[];
   page.on('request',request=>{if(new URL(request.url()).pathname==='/api/trading/quiet_channel/context')reads.push(request.url());});
   await page.clock.install();
   const first=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/trading/quiet_channel/context');
   await page.goto(`${base}/overlay/twitch/quiet_channel`);
   await expect(page.getByRole('heading',{name:'@quiet_channel'})).toBeVisible();
   expect((await first).status()).toBe(404);
   await expect(page.locator('.overlay-ticker')).toHaveCount(0);
   await expect.poll(()=>reads.length).toBe(1);
   await page.waitForTimeout(50);

   await page.clock.fastForward(46_000);
   expect(reads.length,'a 404 is not polled again on the next 45 s cycle').toBe(1);
   const second=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/trading/quiet_channel/context');
   await page.clock.fastForward(50_000);
   expect((await second).status()).toBe(404);
   await expect.poll(()=>reads.length).toBe(2);
   await page.waitForTimeout(50);

   const channels=new TradingChannels(database,{...sources,stream:live});
   await channels.setTradingAsset({login:'quiet_channel',twitchId:'789',displayName:'Quiet'},(await channels.resolve({kind:'coin',coingeckoId:'solana'}))!,'streamer');
   const third=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/trading/quiet_channel/context');
   await page.clock.fastForward(190_000);
   expect((await third).status()).toBe(200);
   await expect(page.locator('.overlay-ticker')).toBeVisible();
   await expect.poll(()=>reads.length).toBe(3);
   await page.waitForTimeout(50);
   await page.clock.fastForward(46_000);
   await expect.poll(()=>reads.length).toBe(4);
  }finally{await close();}
 });
});
