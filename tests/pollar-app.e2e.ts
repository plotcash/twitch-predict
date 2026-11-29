import {test,expect} from '@playwright/test';

test('the main app offers Pollar without requiring an existing wallet',async({page})=>{
 await page.route('**/api/pollar/config',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({publishableKey:'pub_testnet_fixture'})}));
 await page.goto('/app');
 await expect(page.getByRole('button',{name:'Continuar con Google o email'})).toBeVisible();
 await expect(page.getByRole('button',{name:/Conectar Phantom/i})).toHaveCount(0);
});

test('the main app reports an unavailable Pollar configuration',async({page})=>{
 await page.route('**/api/pollar/config',route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));
 await page.goto('/app');
 await expect(page.getByText('Acceso con Pollar no disponible.')).toBeVisible();
});

test('the old market page returns to the main app',async({page})=>{
 await page.goto('/plot-markets.html');
 await expect(page).toHaveURL(/\/app$/);
});

test('the existing saldo layout shows three PLOT packages without a misleading payment action',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 await page.route('**/api/points/me',route=>route.fulfill({json:{id:'fixture',wallet:'fixture-wallet',name:'Fixture',balance:0,bets:[],streamerChannels:[]}}));
 await page.route('**/api/markets',route=>route.fulfill({json:[]}));
 await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
 for(const size of [{width:360,height:640},{width:700,height:600}]){
  await page.setViewportSize(size);await page.goto('/app#balance');
  await expect(page.getByRole('radio',{name:/PLOT/})).toHaveCount(3);
  for(const price of ['1 USDC','3 USDC','5 USDC'])await expect(page.getByText(price,{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Continuar con Pollar'})).toBeDisabled();
  await expect(page.getByText('La compra de PLOT todavía no está disponible.')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 }
});

test('the app displays only finalized PLOT balance and never the legacy points balance',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 const wallet='11111111111111111111111111111111';
 await page.route('**/api/points/me',route=>route.fulfill({json:{id:'fixture',wallet,name:'Fixture',balance:999999,bets:[],streamerChannels:[]}}));
 await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
 await page.route('**/api/plot/v1/account',route=>route.fulfill({json:{wallet,balance:'7',readStatus:'finalized',positions:[]}}));
 let legacyBets=0;
 await page.route('**/api/points/bet',route=>{legacyBets++;return route.fulfill({status:500});});
 await page.goto('/app');
 await expect(page.locator('#own-balance')).toContainText('7');
 await expect(page.locator('#own-balance')).toContainText('PLOT');
 await expect(page.locator('#own-balance')).not.toContainText('999');
 expect(legacyBets).toBe(0);
});

test('streamer controls send lock and resolution to PLOT endpoints',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 await page.route('**/api/points/me',route=>route.fulfill({json:{id:'owner',wallet:'wallet',name:'Streamer',twitch:{id:'123',login:'streamer'},balance:0,bets:[],streamerChannels:['streamer']}}));
 await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
 await page.route('**/api/plot/v1/account',route=>route.fulfill({json:{wallet:'wallet',balance:'0',readStatus:'finalized',positions:[]}}));
 let phase='open';const prediction='plot-'+'a'.repeat(64);
 await page.route('**/api/plot/v1/markets',route=>route.fulfill({json:{markets:[{id:`123:${prediction}`,broadcasterId:'123',predictionId:prediction,title:'¿Gana?',twitchStatus:phase,chainStatus:phase,options:[{id:'0',label:'Sí'},{id:'1',label:'No'}]}]}}));
 const actions:string[]=[];await page.route('**/api/plot/manage/action',async route=>{const body=route.request().postDataJSON();actions.push(body.action);phase=body.action==='lock'?'locked':'resolved';await route.fulfill({json:{status:'pending_chain'}});});
 await page.goto('/app');await expect(page.getByRole('heading',{name:'Tu canal'})).toBeVisible();
 await page.getByRole('button',{name:'Cerrar apuestas'}).click();await page.getByRole('radio',{name:'Sí'}).check();await page.getByRole('button',{name:'Confirmar ganador'}).click();
 expect(actions).toEqual(['lock','resolve']);
});
