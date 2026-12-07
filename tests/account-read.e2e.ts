import {expect,test,type Page} from '@playwright/test';
import {Keypair} from '@solana/web3.js';
import {mkdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {plotAdapter,plotChain,seedPlotMarkets} from './fixtures/plot-chain.js';
import {fixtureProvider} from './fixtures/provider.js';

const shots='test-results/issue';
const noHorizontalScroll=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);

test('My bets shows won and lost positions read from the chain by the server, at 360 and 320 px',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await mkdir(shots,{recursive:true});
 await withDatabase(async(database,accounts)=>{
  const chain=plotChain(),viewer=Keypair.generate().publicKey;
  // 197 markets that ended a day ago without the viewer, and the 3 it bet in: won and claimed, lost, still open.
  const filler=await seedPlotMarkets(database,{count:197,phases:['canceled','resolved']});
  await database.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now()-interval '1 day',winner=CASE WHEN phase='resolved' THEN 'yes' END WHERE namespace=$1",[database.namespace]);
  const mine=[
   {prediction:'plot-won',title:'Wins the first map?',phase:'resolved',option:0,closes:"now()-interval '20 minutes'",settled:"now()-interval '10 minutes'"},
   {prediction:'plot-lost',title:'Wins the second map?',phase:'resolved',option:1,closes:"now()-interval '20 minutes'",settled:"now()-interval '10 minutes'"},
   {prediction:'plot-open',title:'Wins the third map?',phase:'open',option:0,closes:"now()+interval '1 hour'",settled:'NULL'},
  ] as const;
  for(const m of mine)await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,phase,winner,chain_settled_at)
   VALUES($1,'chan',$2,'streamer-wallet','["yes","no"]',${m.closes},${m.closes}+interval '1 hour',$3,'{"yes":"Yes","no":"No"}'::jsonb,'solana-devnet',$4,$5,${m.settled})`,
  [database.namespace,m.prediction,m.title,m.phase,m.phase==='resolved'?'yes':null]);
  for(const row of filler)chain.addMarket({...row,state:row.phase,winner:0,totals:[600n,400n],net:960n});
  for(const m of mine){
   chain.addMarket({broadcaster:'chan',prediction:m.prediction,outcomes:['yes','no'],state:m.phase,winner:0,totals:[600n,400n],net:960n});
   // Each settled position stays on chain with claimed=1: the server pays winners, losers are marked as settled.
   chain.addPosition({broadcaster:'chan',prediction:m.prediction,owner:viewer,option:m.option,stake:100n,claimed:m.phase==='resolved'});
  }
  for(let i=0;i<60;i++)chain.addPosition({...filler[i],owner:Keypair.generate().publicKey,option:i%2,stake:10n});
  chain.setBalance(viewer,2_500n);

  const adapter=plotAdapter(database,chain);
  const provider=fixtureProvider({
   config:{id:'solana-devnet',network:'devnet',asset:{id:chain.mint.toBase58(),symbol:'PLOT',decimals:0},execution:'solana',program:chain.program.toBase58(),mint:chain.mint.toBase58()},
   marketIdentity:twitchMarketHash,
   account:(wallet,only)=>adapter.account(wallet,only),
   marketView:(broadcaster,prediction)=>adapter.marketView(broadcaster,prediction),
   marketViews:refs=>adapter.marketViews(refs),
  });
  const providers=new MarketProviders(provider);
  await marketViewRefresher(database,providers)();

  const {token}=await accounts.walletLogin(viewer.toBase58());
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  try{
   // A real session; only the managed wallet (Crossmint) is turned off.
   await page.addInitScript(value=>localStorage.setItem('pointsToken',value),token);
   await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
   for(const width of [360,320]){
    chain.reset();
    // The PLOT account is the server's answer: never routed here. (The app also asks for the Byte lane, not registered in this server.)
    const accountRead=page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname==='/api/plot/v1/account'&&!url.searchParams.has('providerId');});
    await page.setViewportSize({width,height:740});
    await page.goto(base+'/app#markets');
    await page.getByRole('group',{name:'View bets'}).getByRole('button',{name:'My bets',exact:true}).click();

    const won=page.getByRole('article',{name:'Resolution of Wins the first map?'});
    await expect(won).toBeVisible();
    // The market's result, apart from the personal one, with text and not only color.
    await expect(won.locator('.resolution-outcome.winner')).toContainText('Yes');
    await expect(won.locator('.resolution-outcome.winner')).toContainText('Won');
    await expect(won.locator('.resolution-outcome.loser')).toContainText('No');
    await expect(won.locator('.resolution-outcome.loser')).toContainText('Lost');
    await expect(won.getByText('Official result: Yes')).toBeVisible();
    await expect(won.getByLabel('Your result')).toContainText('Your net profit');
    await expect(won.getByLabel('Net +60 PLOT')).toBeVisible();
    await expect(won.locator('dd',{hasText:/^100 PLOT$/})).toBeVisible();
    await expect(won.locator('dd',{hasText:/^160 PLOT$/})).toBeVisible();

    const lost=page.getByRole('article',{name:'Resolution of Wins the second map?'});
    await expect(lost).toBeVisible();
    await expect(lost.getByText('Official result: Yes')).toBeVisible();
    await expect(lost.getByLabel('Your result')).toContainText('Your net loss');
    await expect(lost.getByLabel('Net −100 PLOT')).toBeVisible();
    await expect(lost.locator('dd',{hasText:/^0 PLOT$/})).toBeVisible();

    await expect(page.getByRole('group',{name:'Your bet on Wins the third map?'})).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    // The list scrolls inside the app: bring the lost card into view so the capture shows both results.
    await lost.scrollIntoViewIfNeeded();
    await page.screenshot({path:`${shots}/account-read-${width}.png`});
    // The server found the positions on chain: no Market or Position of the 197 other markets was read.
    expect((await accountRead).status()).toBe(200);
    expect(chain.calls.getProgramAccounts).toBeGreaterThan(0);
    for(const batch of chain.calls.batches.filter(keys=>keys.length>1))expect(batch).toHaveLength(4);
   }
   expect(errors).toEqual([]);
  // The page keeps the market stream open: close it too, or close() waits for it forever.
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 });
});
