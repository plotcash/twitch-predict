import {test,expect} from '@playwright/test';
import {existsSync,readFileSync} from 'node:fs';

// The Crossmint SDK checks the client key signature in the browser, so the enabled case needs the
// real staging client key from .env (a public, browser-side key). Without it that case is skipped.
const clientApiKey=existsSync('.env')?readFileSync('.env','utf8').match(/^CROSSMINT_CLIENT_API_KEY=(ck_staging_\S+)$/m)?.[1]:undefined;
const config=(body:object,status=200)=>({status,contentType:'application/json',body:JSON.stringify(body)});

test('the main app offers Google or email sign-in without requiring an existing wallet',async({page})=>{
 test.skip(!clientApiKey,'CROSSMINT_CLIENT_API_KEY is not configured');
 await page.route('**/api/managed-wallet/config',route=>route.fulfill(config({provider:'crossmint',clientApiKey,environment:'staging',chain:'solana',network:'devnet'})));
 for(const width of [360,320]){
  await page.setViewportSize({width,height:740});await page.goto('/app');
  const managed=page.getByRole('button',{name:'Continue with Google or email'});
  await expect(managed).toBeVisible();await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
  const phantom=await page.getByRole('button',{name:'Continue with Phantom'}).boundingBox(),box=await managed.boundingBox();
  expect(box&&box.height).toBeGreaterThanOrEqual(44);
  expect(phantom&&box&&Math.abs(box.y-phantom.y)).toBeGreaterThanOrEqual(10);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 }
});

test('the main app reports an unavailable managed sign-in configuration',async({page})=>{
 await page.route('**/api/managed-wallet/config',route=>route.fulfill(config({},503)));
 await page.goto('/app');
 await expect(page.getByText('Google and email sign-in is not available right now.')).toBeVisible();
});

test('the old market page returns to the main app',async({page})=>{
 await page.goto('/plot-markets.html');
 await expect(page).toHaveURL(/\/app$/);
});

test('the saldo screen shows one purchase card with three packages and a payment choice',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet:'fixture-wallet',name:'Fixture',balance:0,bets:[],streamerChannels:[]}}));
  await page.route('**/api/managed-wallet/config',route=>route.fulfill(config({},503)));
 await page.route('**/api/markets',route=>route.fulfill({json:[]}));
  await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
 for(const size of [{width:360,height:640},{width:700,height:600}]){
  await page.setViewportSize(size);await page.goto('/app#balance');
  await expect(page.getByRole('heading',{name:'Your points'})).toHaveCSS('font-family',/Inter/);
  // One purchase card: one package group and one payment choice, never two parallel boxes.
  await expect(page.locator('.funding-panel')).toHaveCount(1);
  await expect(page.getByRole('radio',{name:/PLOT/})).toHaveCount(3);
  await expect(page.getByRole('heading',{name:'Buy points'})).toHaveCSS('font-family',/Inter/);
  const cards=page.locator('.funding-package');await expect(cards.first()).toHaveCSS('border-radius','12px');
  await page.getByRole('radio',{name:'USDC · Google or email'}).check();
  for(const price of ['1 USDC','3 USDC','5 USDC'])await expect(page.getByText(price,{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/Add .*USDC/})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Buy points'})).toBeDisabled();
  await expect(page.getByText('PLOT purchases are not available yet.')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 }
});

test('the app displays only finalized PLOT balance and never the legacy points balance',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 const wallet='11111111111111111111111111111111';
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet,name:'Fixture',balance:999999,bets:[],streamerChannels:[]}}));
 await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
 await page.route('**/api/plot/v1/config',route=>route.fulfill({json:{id:'solana-devnet',network:'devnet',execution:'solana',asset:{id:'PLOT',symbol:'PLOT',decimals:0},program:wallet,mint:wallet}}));
 await page.route('**/api/plot/v1/markets',route=>route.fulfill({json:{markets:[]}}));
 await page.route('**/api/plot/v1/account',route=>route.fulfill({json:{wallet,balance:'7',readStatus:'finalized',positions:[]}}));
 let legacyBets=0;
 await page.route('**/api/points/bet',route=>{legacyBets++;return route.fulfill({status:500});});
 await page.goto('/app');
 await expect(page.locator('#own-balance')).toContainText('7');
 await expect(page.locator('#own-balance')).toContainText('PLOT');
 await expect(page.locator('#own-balance')).not.toContainText('999');
 expect(legacyBets).toBe(0);
});

test('logging out ends the session on the server and clears it from the browser even offline',async({page})=>{
 await page.goto('/app');
 await page.evaluate(()=>{localStorage.setItem('pointsToken','a'.repeat(64));localStorage.setItem('plotLoginMethod','phantom');localStorage.setItem('plot.managed.intent.v1.x','pending');});
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet:null,name:'Fixture',twitch:{id:'1',login:'viewer',displayName:'Viewer'},balance:0,bets:[],streamerChannels:[]}}));
 let logouts=0;await page.route('**/api/account/logout',route=>{logouts++;expect(route.request().headers().authorization).toBe(`Bearer ${'a'.repeat(64)}`);return route.abort();});
 await page.setViewportSize({width:320,height:640});await page.goto('/app#profile');await page.reload();
 const button=page.getByRole('button',{name:'Log out'});expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
 await button.click();
 await expect(page.getByRole('region',{name:'Sign in'})).toBeVisible();expect(logouts).toBe(1);
 expect(await page.evaluate(()=>Object.keys(localStorage))).toEqual(['plot.managed.intent.v1.x']);
});

test('streamer controls send lock and resolution to PLOT endpoints',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'owner',wallet:'wallet',name:'Streamer',twitch:{id:'123',login:'streamer'},balance:0,bets:[],streamerChannels:['streamer']}}));
 await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
 await page.route('**/api/plot/v1/account',route=>route.fulfill({json:{wallet:'wallet',balance:'0',readStatus:'finalized',positions:[]}}));
 let phase='open';const prediction='plot-'+'a'.repeat(64);
 await page.route(url=>url.pathname==='/api/plot/v1/markets'&&url.searchParams.get('plotBroadcaster')==='123',route=>route.fulfill({json:{markets:[{id:`123:${prediction}`,broadcasterId:'123',predictionId:prediction,title:'¿Gana?',twitchStatus:phase,chainStatus:phase,options:[{id:'0',label:'Sí'},{id:'1',label:'No'}]}]}}));
 const actions:string[]=[];await page.route('**/api/plot/manage/action',async route=>{const body=route.request().postDataJSON();actions.push(body.action);phase=body.action==='lock'?'locked':'resolved';await route.fulfill({json:{status:'pending_chain'}});});
 await page.goto('/app');await expect(page.getByRole('heading',{name:'Your channel'})).toBeVisible();
 await page.getByRole('button',{name:'Close bets'}).click();await page.getByRole('radio',{name:'Sí'}).check();await page.getByRole('button',{name:'Confirm winner'}).click();
 await expect.poll(()=>actions).toEqual(['lock','resolve']);
});
test('streamer console names the winner of settled markets and explains what is pending',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'owner',wallet:'wallet',name:'Streamer',twitch:{id:'123',login:'streamer'},balance:0,bets:[],streamerChannels:['streamer']}}));
 await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
 await page.route('**/api/plot/v1/account',route=>route.fulfill({json:{wallet:'wallet',balance:'0',readStatus:'finalized',positions:[]}}));
 const market=(n:string,title:string,twitchStatus:string,chainStatus:string|null,extra:Record<string,unknown>={})=>({id:`123:plot-${n.repeat(64)}`,broadcasterId:'123',predictionId:`plot-${n.repeat(64)}`,title,twitchStatus,chainStatus,winnerId:null,streamerFee:null,closesAt:'2100-01-01T12:00:00Z',options:[{id:'0',label:'Sí',stake:'30'},{id:'1',label:'No',stake:'10'}],...extra});
 await page.route(url=>url.pathname==='/api/plot/v1/markets'&&url.searchParams.get('plotBroadcaster')==='123',route=>route.fulfill({json:{markets:[
  market('a','Ya resuelto','resolved','resolved',{winnerId:'0',streamerFee:'1',closesAt:'2000-01-01T00:00:00Z'}),
  market('b','Ganador elegido','resolved','locked',{winnerId:'1'}),
  market('c','Cancelado','canceled','canceled'),
  market('d','Cerrado','locked','locked'),
 ]}}));
 await page.setViewportSize({width:360,height:800});
 await page.goto('/app');
 const resolved=page.getByRole('article',{name:'Ya resuelto: Resolved'});
 await expect(resolved.getByText('Winner: Sí')).toBeVisible();
 await expect(resolved.getByRole('listitem').filter({hasText:'Sí'})).toContainText('Winner');
 await expect(resolved.getByRole('listitem').filter({hasText:'No'})).toContainText('Lost');
 await expect(resolved.getByText('Your fee: 1 PLOT')).toBeVisible();
 await expect(resolved.getByRole('button')).toHaveCount(0);
 const settling=page.getByRole('article',{name:'Ganador elegido: Settling'});
 await expect(settling.getByRole('status')).toContainText('Winner picked: No. Pays out after');
 await expect(page.getByRole('article',{name:'Cancelado: Canceled'}).getByText('Canceled · every bet was refunded')).toBeVisible();
 const closed=page.getByRole('article',{name:'Cerrado: Bets closed'});
 await expect(closed.getByRole('radio',{name:/Sí/})).toBeVisible();
 await expect(closed.getByRole('button',{name:'Confirm winner'})).toBeDisabled();
 await expect(page.getByText('Transaction awaiting Solana confirmation.')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:'test-results/streamer-settled-360.png',fullPage:true});
});
