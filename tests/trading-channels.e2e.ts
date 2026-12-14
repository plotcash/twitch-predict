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

/** A tall viewport, so the whole Trading section shows under the app's fixed header. */
async function shoot(page:Page,section:ReturnType<Page['getByRole']>,width:number,name:string){
 await page.setViewportSize({width,height:2200});
 await section.evaluate(node=>node.scrollIntoView({block:'end'}));
 await page.screenshot({path:`${SHOTS}/${name}.png`});
}

/** Every button and field of the trading UI is at least 44 × 44 px (layout size: the profile's entrance animation scales it for a moment), and nothing scrolls sideways. */
async function checkLayout(page:Page,width:number){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 const small=await page.locator('.trading-config button:visible, .trading-config input:not([type=checkbox]):visible, .trading-config select:visible, .trading-check:visible').evaluateAll(nodes=>nodes
  .map(node=>{const box=node as HTMLElement;return {text:(box.textContent||box.getAttribute('aria-label')||box.tagName).trim().slice(0,40),width:box.offsetWidth,height:box.offsetHeight};})
  .filter(box=>box.width<44||box.height<44));
 expect(small).toEqual([]);
}

test('a streamer and the operator set the asset a trading channel is watching, with CoinGecko mocked',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 mkdirSync(SHOTS,{recursive:true});
 await withDatabase(async(database,accounts)=>{
  const streamer=await accounts.walletLogin('fixture-wallet');
  await accounts.linkTwitch(streamer.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
  const profile=await accounts.me(streamer.token);
  await database.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[database.namespace,profile.id]);
  const {sources,calls}=fixtureTradingSources({unlisted:true,secondPool:true});
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const baseProvider=fixtureProvider();
  const app=cloudApp(database,{
   AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',
   PLOT_TRADING_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-master-password',
  },fixtureProvider({config:{...baseProvider.config,id:'solana-devnet'}}),{tradingSources:sources});
  server.on('request',app);
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const browserHosts=new Set<string>();
  page.on('request',request=>browserHosts.add(new URL(request.url()).hostname));
  try{
   expect((await page.request.get(base+'/api/trading/streamer')).status()).toBe(404);

   // The streamer, in the app at 360 px.
   await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
   await page.addInitScript(token=>localStorage.setItem('pointsToken',token),streamer.token);
   await page.setViewportSize({width:360,height:780});
   await page.goto(base+'/app#profile');
   const section=page.getByRole('region',{name:'Trading'});
   await expect(section).toBeVisible();
   await expect(section.getByText('No asset yet.',{exact:false})).toBeVisible();
   await shoot(page,section,360,'trading-streamer-empty-360');
   await page.setViewportSize({width:360,height:780});
   await section.getByLabel('Name, symbol or Solana mint').fill('SOL');
   await section.getByRole('button',{name:'Search'}).click();
   const results=section.getByRole('region',{name:'Results for SOL'});
   await expect(results.getByRole('listitem')).toHaveCount(4);
   const solana=results.getByRole('listitem').filter({hasText:'Solana'}).first();
   await expect(solana).toContainText('$59.55');
   await expect(solana).toContainText('Down 0.50% in 24 h');
   await expect(solana).toContainText('$2.6B traded in 24 h');
   const wrapped=results.getByRole('listitem').filter({hasText:'Wrapped SOL'});
   await expect(wrapped).toContainText('SOL / USDC on Orca');
   await expect(wrapped).toContainText('$14.6M liquidity');
   await expect(results.getByRole('listitem').filter({hasText:'Solana Name Service'})).toContainText('Can’t pick it: there is no current price.');
   await expect(results.getByText('Data provided by')).toBeVisible();
   await expect(results.getByRole('link',{name:'CoinGecko'})).toHaveAttribute('href','https://www.coingecko.com');
   await checkLayout(page,360);
   await shoot(page,section,360,'trading-streamer-results-360');
   await page.setViewportSize({width:360,height:780});

   await solana.getByRole('button',{name:'Watch SOL'}).click();
   await expect(section.getByRole('status')).toHaveText('Now watching SOL.');
   await expect(section.locator('.trading-current')).toContainText('Solana');
   await expect(section.locator('.trading-current')).toContainText('Set by the streamer');
   expect(await (await page.request.get(base+'/api/trading/streamer')).json()).toMatchObject({login:'streamer',asset:{kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'},assetSource:'streamer'});

   await section.getByRole('checkbox',{name:'Open markets automatically while live'}).check();
   await section.getByRole('checkbox',{name:/Momentum/}).check();
   await section.getByLabel('Window',{exact:true}).selectOption('30');
   await section.getByRole('button',{name:'Save rules'}).click();
   await expect(section.getByRole('status')).toHaveText('Trading rules saved.');
   const stored=await database.query<{settings:unknown;asset_source:string}>('SELECT settings,asset_source FROM plot_private.trading_channels WHERE namespace=$1 AND login=$2',[database.namespace,'streamer']);
   expect(stored.rows[0]).toEqual({asset_source:'streamer',settings:{autoOpen:true,templates:['direction','move','momentum'],windowMinutes:30,cadenceMinutes:20,betSeconds:180}});
   for(const width of [360,320]){
    await page.setViewportSize({width,height:780});
    await section.scrollIntoViewIfNeeded();
    await checkLayout(page,width);
    await shoot(page,section,width,`trading-streamer-${width}`);
   }

   // Rules still being edited survive picking another asset.
   await page.setViewportSize({width:360,height:780});
   await section.getByLabel('Window',{exact:true}).selectOption('60');
   await expect(section.getByText('Unsaved changes.')).toBeVisible();
   await section.getByLabel('Name, symbol or Solana mint').fill(SOL_MINT);
   await section.getByRole('button',{name:'Search'}).click();
   await section.getByRole('listitem').filter({hasText:'Wrapped SOL'}).getByRole('button',{name:'Watch SOL'}).click();
   await expect(section.getByText('Now watching SOL.')).toBeVisible();
   await expect(section.locator('.trading-current')).toContainText('Wrapped SOL');
   await expect(section.getByLabel('Window',{exact:true})).toHaveValue('60');
   await expect(section.getByText('Unsaved changes.')).toBeVisible();
   // Someone else saves in between: our save gets a 409, the channel reloads and the edits stay for a second save.
   const {rows:[current]}=await database.query<{revision:number;settings:object}>('SELECT revision,settings FROM plot_private.trading_channels WHERE namespace=$1 AND login=$2',[database.namespace,'streamer']);
   await new TradingChannels(database,sources).configure({login:'streamer',twitchId:'123',displayName:'Streamer'},{settings:{...current.settings,cadenceMinutes:45},revision:current.revision});
   await section.getByRole('button',{name:'Save rules'}).click();
   await expect(section.getByRole('alert')).toContainText('Someone else changed this channel');
   await expect(section.getByLabel('Window',{exact:true})).toHaveValue('60');
   await section.getByRole('button',{name:'Save rules'}).click();
   await expect(section.getByText('Trading rules saved.')).toBeVisible();
   await expect(section.getByText('Unsaved changes.')).toHaveCount(0);
   const saved=await database.query<{settings:{windowMinutes:number};revision:number}>('SELECT settings,revision FROM plot_private.trading_channels WHERE namespace=$1 AND login=$2',[database.namespace,'streamer']);
   expect([saved.rows[0].settings.windowMinutes,saved.rows[0].revision]).toEqual([60,current.revision+2]);

   // The operator, at 320 px, sets another channel's asset to a Solana token by its mint.
   await page.setViewportSize({width:320,height:780});
   expect((await page.goto(base+'/operador/trading'))?.status()).toBe(200);
   await page.getByLabel('Operator password').fill('wrong');
   await page.getByRole('button',{name:'Sign in'}).click();
   await expect(page.getByRole('alert')).toHaveText('Wrong password.');
   await page.getByLabel('Operator password').fill('fixture-master-password');
   await page.getByRole('button',{name:'Sign in'}).click();
   await expect(page.getByLabel('Twitch channel')).toContainText('Streamer (@streamer) · SOL');
   await page.getByLabel('Other channel').fill('@Other_Streamer');
   await page.getByRole('button',{name:'Open channel'}).click();
   const panel=page.getByRole('region',{name:/Other/});
   await expect(panel.getByText('No asset yet.',{exact:false})).toBeVisible();
   await panel.getByLabel('Name, symbol or Solana mint').fill(SOL_MINT);
   await panel.getByRole('button',{name:'Search'}).click();
   const token=panel.getByRole('listitem');
   await expect(token).toHaveCount(1);
   await expect(token).toContainText('Solana token · DEX pool price');
   await expect(page.getByText('On-chain data provided by')).toBeVisible();
   await checkLayout(page,320);
   await page.screenshot({path:`${SHOTS}/trading-operator-results-320.png`,fullPage:true});
   await token.getByRole('button',{name:'Watch SOL'}).click();
   await expect(panel.getByRole('status')).toHaveText('Now watching SOL.');
   await expect(panel.locator('.trading-current')).toContainText('Set by the operator');
   expect(await (await page.request.get(base+'/api/trading/other_streamer')).json()).toMatchObject({asset:{kind:'solana_token',mint:SOL_MINT,pool:ORCA_SOL_USDC},assetSource:'operator'});
   for(const width of [360,320]){
    await page.setViewportSize({width,height:780});
    await checkLayout(page,width);
    await page.screenshot({path:`${SHOTS}/trading-operator-${width}.png`,fullPage:true});
   }
   // CoinGecko is called by the server only: the browser never talks to it, so the key never reaches a viewer.
   expect(calls.length).toBeGreaterThan(0);
   expect([...browserHosts].filter(host=>/coingecko|geckoterminal/.test(host))).toEqual([]);
   expect(calls.filter(url=>url.search.includes('CG-'))).toEqual([]);
   expect(errors).toEqual([]);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
 });
});
