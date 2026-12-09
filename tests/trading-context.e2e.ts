import {expect,test,type Page} from '@playwright/test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdirSync} from 'node:fs';
import {cloudApp} from '../src/cloud/app.js';
import {TradingChannels} from '../src/cloud/trading-channels.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';
import {ORCA_SOL_USDC,SOL_MINT,fixtureTradingSources} from './fixtures/trading.js';

const SHOTS='test-results/issue';

/** Nothing scrolls sideways, and every button and link of the card and its sheet, the attribution links included, is at least 44 px tall. */
async function checkLayout(page:Page,width:number){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 const small=await page.locator('.trading-ctx button:visible, .trading-ctx-links a:visible, .trading-ctx-attribution a:visible').evaluateAll(nodes=>nodes
  .map(node=>{const box=node as HTMLElement,rect=box.getBoundingClientRect();return {text:(box.textContent||box.tagName).trim().slice(0,40),width:Math.round(rect.width),height:Math.round(rect.height)};})
  .filter(box=>box.width<44||box.height<44));
 expect(small).toEqual([]);
}

test('a viewer sees what the streamer is watching, in plain words, at 360 and 320 px, with CoinGecko mocked',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 test.setTimeout(90_000);
 mkdirSync(SHOTS,{recursive:true});
 await withDatabase(async(database,accounts)=>{
  const viewer=await accounts.walletLogin('fixture-viewer-wallet');
  // Unlisted, with a second pool: the SOL mint goes through the token path (a listed mint resolves as its coin since #182).
  const {sources,calls}=fixtureTradingSources({unlisted:true,secondPool:true});
  const channels=new TradingChannels(database,sources);
  const identity={login:'streamer',twitchId:'123',displayName:'Streamer'};
  const token=(await channels.resolve({kind:'solana_token',mint:SOL_MINT}))!,coin=(await channels.resolve({kind:'coin',coingeckoId:'solana'}))!;
  await channels.setTradingAsset(identity,token,'streamer');
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const baseProvider=fixtureProvider();
  const app=cloudApp(database,{
   AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',PLOT_TRADING_ENABLED:'true',
  },fixtureProvider({config:{...baseProvider.config,id:'solana-devnet'}}),{tradingSources:sources});
  server.on('request',app);
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  try{
   await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
   await page.addInitScript(sessionToken=>localStorage.setItem('pointsToken',sessionToken),viewer.token);
   await page.clock.install();
   await page.setViewportSize({width:360,height:780});
   await page.goto(`${base}/app?channel=streamer#markets`);

   const card=page.getByRole('region',{name:/What they’re watching/});
   await expect(card).toBeVisible();
   await expect(card.getByRole('heading',{name:/Wrapped SOL/})).toBeVisible();
   await expect(card.getByLabel('Price',{exact:true})).toHaveText('$59.54');
   await expect(card.getByLabel('Price change')).toContainText('1 h:');
   await expect(card.getByLabel('Price change')).toContainText('24 h:');
   await expect(card.getByRole('img',{name:/SOL price over the last 24 hours/})).toBeVisible();
   await expect(card.getByText('Easy to buy and sell: $14.6M in Orca')).toBeVisible();
   await expect(card.getByText('Last hour: more sells than buys (988 vs 605)')).toBeVisible();
   await expect(card.getByText('No issues found in these checks: the creator can no longer mint more tokens or freeze accounts')).toBeVisible();
   await expect(card.getByText('Data provided by',{exact:true})).toBeVisible();
   await expect(card.getByRole('link',{name:'CoinGecko'})).toHaveAttribute('href','https://www.coingecko.com');
   await expect(card.getByRole('link',{name:'GeckoTerminal'})).toHaveAttribute('href','https://www.geckoterminal.com');
   await expect(card.getByText('On-chain data provided by')).toBeVisible();
   await checkLayout(page,360);
   await card.scrollIntoViewIfNeeded();
   await page.screenshot({path:`${SHOTS}/viewer-context-360.png`});

   await page.setViewportSize({width:320,height:700});
   await checkLayout(page,320);
   await page.screenshot({path:`${SHOTS}/viewer-context-320.png`});

   // A tap opens the detail, with the numbers and the links to the sources.
   await page.setViewportSize({width:360,height:780});
   await card.getByRole('button',{name:'See details'}).click();
   const sheet=page.getByRole('dialog',{name:'Details of SOL'});
   await expect(sheet).toBeVisible();
   await expect(sheet.getByText('Pool liquidity')).toBeVisible();
   await expect(sheet.getByText('GeckoTerminal score')).toBeVisible();
   await expect(sheet.getByText('The creator no longer can').first()).toBeVisible();
   await expect(sheet.getByText(SOL_MINT)).toBeVisible();
   await expect(sheet.getByText(/In the last 24 h, SOL moved more than [\d.]+% in 15 min in/)).toBeVisible();
   await expect(sheet.getByRole('link',{name:/View on CoinGecko/})).toHaveAttribute('href','https://www.coingecko.com/en/coins/wrapped-solana');
   await expect(sheet.getByRole('link',{name:/View on GeckoTerminal/})).toHaveAttribute('href',`https://www.geckoterminal.com/solana/pools/${ORCA_SOL_USDC}`);
   await expect(sheet.getByText('On-chain data provided by')).toBeVisible();
   await page.screenshot({path:`${SHOTS}/viewer-context-sheet-360.png`});
   await page.setViewportSize({width:320,height:700});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
   await page.screenshot({path:`${SHOTS}/viewer-context-sheet-320.png`});
   await sheet.getByRole('button',{name:'Close'}).click();
   await expect(sheet).toHaveCount(0);
   await page.setViewportSize({width:360,height:780});

   // The streamer switches to a coin while the viewer is looking: the card follows and says so.
   await channels.setTradingAsset(identity,coin,'streamer');
   await page.clock.fastForward(46_000);
   await expect(card.getByRole('heading',{name:/Solana/})).toBeVisible();
   await expect(card.getByRole('status').filter({hasText:'The streamer switched asset: now watching SOL (was SOL)'})).toBeVisible();
   await expect(card.getByText('Easy to buy and sell: $2.6B traded per day')).toBeVisible();
   await expect(card.getByText('Large coin: ranked #7 by market cap')).toBeVisible();
   await expect(card.getByLabel('Price',{exact:true})).toHaveText('$59.55');
   await expect(card.getByText('On-chain data provided by')).toHaveCount(0);
   await page.screenshot({path:`${SHOTS}/viewer-context-coin-360.png`});
   await card.getByRole('button',{name:'Got it'}).click();
   await expect(card.getByRole('status')).toHaveCount(0);

   // CoinGecko goes down after the card was shown: the last data stays, with a notice.
   await page.route('**/api/trading/streamer/context',route=>route.fulfill({status:503,json:{error:'CoinGecko did not respond. Try again.',reason:'upstream'}}));
   await page.clock.fastForward(46_000);
   await expect(card.getByText('Data not available right now. Showing the latest we have.')).toBeVisible();
   await expect(card.getByLabel('Price',{exact:true})).toHaveText('$59.55');

   // A first load that fails says so and offers a retry that works once CoinGecko is back.
   await page.reload();
   await expect(card.getByText('Data not available right now',{exact:true})).toBeVisible();
   await expect(card.getByText('Data provided by',{exact:true})).toBeVisible();
   await checkLayout(page,360);
   await page.screenshot({path:`${SHOTS}/viewer-context-unavailable-360.png`});
   await page.unroute('**/api/trading/streamer/context');
   await card.getByRole('button',{name:'Retry'}).click();
   await expect(card.getByRole('heading',{name:/Solana/})).toBeVisible();

   // A channel that watches nothing shows no card.
   expect((await page.request.get(`${base}/api/trading/nobody_here/context`,{timeout:5000})).status()).toBe(404);
   const other=await page.context().newPage();
   await other.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
   await other.setViewportSize({width:360,height:780});
   await other.goto(`${base}/app?channel=nobody_here#markets`);
   await expect(other.getByRole('textbox',{name:'Search streamers or games'})).toBeVisible();
   await expect(other.getByRole('region',{name:/What they’re watching/})).toHaveCount(0);

   // With the flag off the page asks the trading API for nothing.
   const dark=createServer();
   await new Promise<void>(resolve=>dark.listen(0,'127.0.0.1',resolve));
   const darkBase=`http://127.0.0.1:${(dark.address() as AddressInfo).port}`;
   dark.on('request',cloudApp(database,{
    AUTH_ORIGIN:darkBase,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',
   },fixtureProvider({config:{...baseProvider.config,id:'solana-devnet'}}),{tradingSources:sources}));
   try{
    const asked:string[]=[];
    const flagOff=await page.context().newPage();
    await flagOff.addInitScript(sessionToken=>localStorage.setItem('pointsToken',sessionToken),viewer.token);
    flagOff.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/trading'))asked.push(request.url());});
    await flagOff.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
    await flagOff.goto(`${darkBase}/app?channel=streamer#markets`);
    await expect(flagOff.getByRole('textbox',{name:'Search streamers or games'})).toBeVisible();
    await expect(flagOff.getByRole('region',{name:/What they’re watching/})).toHaveCount(0);
    await flagOff.waitForTimeout(500);
    expect(asked).toEqual([]);
   }finally{dark.closeAllConnections();await new Promise<void>(resolve=>dark.close(()=>resolve()));}

   expect(calls.every(url=>url.hostname==='api.coingecko.com')).toBe(true);
   expect(errors).toEqual([]);
  }finally{
   // The pages keep their market streams open; the server would wait for them.
   server.closeAllConnections();
   await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
 });
});
