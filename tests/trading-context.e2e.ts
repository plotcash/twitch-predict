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

/** Nothing scrolls sideways, and every button and link of the card and its sheet is at least 44 px tall. */
async function checkLayout(page:Page,width:number){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 const small=await page.locator('.trading-ctx button:visible, .trading-ctx-links a:visible').evaluateAll(nodes=>nodes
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
  const {sources,calls}=fixtureTradingSources();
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

   const card=page.getByRole('region',{name:/Qué está mirando/});
   await expect(card).toBeVisible();
   await expect(card.getByRole('heading',{name:/Wrapped SOL/})).toBeVisible();
   await expect(card.getByLabel('Precio',{exact:true})).toHaveText('$59.54');
   await expect(card.getByLabel('Variación del precio')).toContainText('1 h');
   await expect(card.getByLabel('Variación del precio')).toContainText('24 h');
   await expect(card.getByRole('img',{name:/Precio de SOL en las últimas 24 horas/})).toBeVisible();
   await expect(card.getByText('Fácil de comprar y vender: $14.6M en Orca')).toBeVisible();
   await expect(card.getByText('Última hora: más ventas que compras (988 contra 605)')).toBeVisible();
   await expect(card.getByText('Sin señales de alarma: el creador no puede emitir más tokens ni congelar cuentas')).toBeVisible();
   await expect(card.getByText('Data provided by')).toBeVisible();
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
   await card.getByRole('button',{name:'Ver detalle'}).click();
   const sheet=page.getByRole('dialog',{name:'Detalle de SOL'});
   await expect(sheet).toBeVisible();
   await expect(sheet.getByText('Liquidez del pool')).toBeVisible();
   await expect(sheet.getByText('Puntaje GeckoTerminal')).toBeVisible();
   await expect(sheet.getByText('El creador ya no puede').first()).toBeVisible();
   await expect(sheet.getByText(SOL_MINT)).toBeVisible();
   await expect(sheet.getByText(/En las últimas 24 h, SOL se movió más de [\d.]+% en 15 min en/)).toBeVisible();
   await expect(sheet.getByRole('link',{name:/Ver en CoinGecko/})).toHaveAttribute('href','https://www.coingecko.com/en/coins/wrapped-solana');
   await expect(sheet.getByRole('link',{name:/Ver en GeckoTerminal/})).toHaveAttribute('href',`https://www.geckoterminal.com/solana/pools/${ORCA_SOL_USDC}`);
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
   await expect(card.getByRole('status').filter({hasText:'El streamer cambió de activo: ahora mira SOL (antes, SOL)'})).toBeVisible();
   await expect(card.getByText('Fácil de comprar y vender: se operan $2.6B por día')).toBeVisible();
   await expect(card.getByText('Moneda grande: puesto 7 por valor de mercado')).toBeVisible();
   await expect(card.getByLabel('Precio',{exact:true})).toHaveText('$59.55');
   await expect(card.getByText('On-chain data provided by')).toHaveCount(0);
   await page.screenshot({path:`${SHOTS}/viewer-context-coin-360.png`});
   await card.getByRole('button',{name:'Entendido'}).click();
   await expect(card.getByRole('status')).toHaveCount(0);

   // CoinGecko goes down after the card was shown: the last data stays, with a notice.
   await page.route('**/api/trading/streamer/context',route=>route.fulfill({status:503,json:{error:'CoinGecko did not respond. Try again.',reason:'upstream'}}));
   await page.clock.fastForward(46_000);
   await expect(card.getByText('Datos no disponibles ahora. Mostramos los últimos que tenemos.')).toBeVisible();
   await expect(card.getByLabel('Precio',{exact:true})).toHaveText('$59.55');

   // A first load that fails says so and offers a retry that works once CoinGecko is back.
   await page.reload();
   await expect(card.getByText('Datos no disponibles ahora')).toBeVisible();
   await expect(card.getByText('Data provided by')).toBeVisible();
   await checkLayout(page,360);
   await page.screenshot({path:`${SHOTS}/viewer-context-unavailable-360.png`});
   await page.unroute('**/api/trading/streamer/context');
   await card.getByRole('button',{name:'Reintentar'}).click();
   await expect(card.getByRole('heading',{name:/Solana/})).toBeVisible();

   // A channel that watches nothing shows no card.
   expect((await page.request.get(`${base}/api/trading/nobody_here/context`,{timeout:5000})).status()).toBe(404);
   const other=await page.context().newPage();
   await other.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
   await other.setViewportSize({width:360,height:780});
   await other.goto(`${base}/app?channel=nobody_here#markets`);
   await expect(other.getByRole('textbox',{name:'Search streamers or games'})).toBeVisible();
   await expect(other.getByRole('region',{name:/Qué está mirando/})).toHaveCount(0);

   expect(calls.every(url=>url.hostname==='api.coingecko.com')).toBe(true);
   expect(errors).toEqual([]);
  }finally{
   // The pages keep their market streams open; the server would wait for them.
   server.closeAllConnections();
   await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
 });
});
