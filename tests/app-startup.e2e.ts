import {test,expect,devices} from '@playwright/test';
import type {Page,Route} from '@playwright/test';
import {signIn} from './fixtures/phantom.js';
import {crossmintStubSource} from './fixtures/crossmint-stub.js';
import type {StubWindow} from './fixtures/crossmint-stub.js';

// Startup of /app without the Crossmint SDK. These tests never read .env: the managed-wallet config is
// faked with a `ck_` key. Where the SDK would mount, `crossmint-runtime-*.js` is replaced by a stub that
// implements the host contract (see fixtures/crossmint-stub.ts); the real chunk is only imported, never mounted.
test.use({...devices['Pixel 8']});

const widths=[360,320];
const chunk='**/chunks/crossmint-runtime-*.js';
const RUNTIME_LOAD_ERROR='Google and email sign-in did not load. Try again.';
const managedLabel='Continue with Google or email';

async function fakeConfig(page:Page){
 await page.route('**/api/managed-wallet/config',route=>route.fulfill({json:{provider:'crossmint',clientApiKey:'ck_staging_fake',environment:'staging',chain:'solana',network:'devnet'}}));
}
/** Keeps matching requests pending until `release`, which then answers them (and later ones) with `answer`. */
async function hold(page:Page,glob:string){
 const waiting:Route[]=[];let answer:((route:Route)=>Promise<void>)|null=null;
 await page.route(glob,async route=>{if(answer)await answer(route);else waiting.push(route);});
 return {
  get pending(){return waiting.length;},
  async release(next:(route:Route)=>Promise<void>=route=>route.continue()){answer=next;await Promise.all(waiting.splice(0).map(next));},
 };
}
const withStub=(route:Route)=>route.fulfill({contentType:'text/javascript',body:crossmintStubSource});
const crossmintCalls=(page:Page)=>{const hosts:string[]=[];page.on('request',request=>{const {hostname}=new URL(request.url());if(hostname==='crossmint.com'||hostname.endsWith('.crossmint.com'))hosts.push(request.url());});return hosts;};
const apiCalls=(page:Page)=>{const paths:string[]=[];page.on('request',request=>{const {pathname}=new URL(request.url());if(pathname.startsWith('/api/'))paths.push(pathname);});return paths;};
const chunkRequests=(page:Page)=>{const urls:string[]=[];page.on('request',request=>{if(/\/chunks\/crossmint-runtime-[^/]*\.js/.test(request.url()))urls.push(request.url());});return urls;};
const noHorizontalScroll=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);
/** Resolves once `count()` stops changing for a second. Not `networkidle`: a held chunk keeps the page "loading". */
async function quiet(count:()=>number){
 let last=-1,since=Date.now();
 while(Date.now()-since<1000){await new Promise(resolve=>setTimeout(resolve,100));const now=count();if(now!==last){last=now;since=Date.now();}}
}
const shot=(page:Page,name:string,width:number)=>page.screenshot({path:`test-results/issue/startup-${name}-${width}.png`});
const stub=(page:Page)=>page.evaluate(()=>{const w=window as unknown as StubWindow;return {logins:w.__stubLogins??0,prefetch:w.__stubPrefetch};});

for(const width of widths){
 test.describe(`${width} px`,()=>{
  test.beforeEach(async({page})=>{await page.setViewportSize({width,height:740});});

  test('sin sesión: el login se pinta con el SDK retenido',async({page})=>{
   await fakeConfig(page);const held=await hold(page,chunk);
   await page.goto('/app');
   const managed=page.getByRole('button',{name:managedLabel}),phantom=page.getByRole('button',{name:'Continue with Phantom'});
   await expect(managed).toBeVisible();await expect(phantom).toBeVisible();
   // Wait for the idle preload to ask for the chunk, so the screen above really painted while it was pending.
   await expect.poll(()=>held.pending).toBeGreaterThan(0);
   const box=await managed.boundingBox();expect(box&&box.height).toBeGreaterThanOrEqual(44);
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'login-sdk-retenido',width);
  });

  test('sin sesión: ningún request a Crossmint ni con la precarga',async({page})=>{
   await fakeConfig(page);await page.route(/\.crossmint\.com\//,route=>route.abort());
   const hosts=crossmintCalls(page),preload=page.waitForRequest(/\/chunks\/crossmint-runtime-[^/]*\.js/);
   await page.goto('/app');
   await expect(page.getByRole('button',{name:managedLabel})).toBeVisible();
   const response=await (await preload).response();expect(response?.ok()).toBe(true);
   await page.waitForLoadState('networkidle');await page.waitForTimeout(2000);
   expect(hosts).toEqual([]);
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'sin-crossmint',width);
  });

  test('sin sesión: con Save-Data el chunk no se precarga',async({page})=>{
   await fakeConfig(page);
   await page.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:{saveData:true},configurable:true}));
   const chunks=chunkRequests(page),hosts=crossmintCalls(page);
   await page.goto('/app');
   await expect(page.getByRole('button',{name:managedLabel})).toBeVisible();
   await page.waitForTimeout(3000);
   expect(chunks).toEqual([]);expect(hosts).toEqual([]);
  });

  test('sin sesión: los requests de arranque salen antes del código de la app',async({page})=>{
   const held=await hold(page,'**/chunks/**'),api=apiCalls(page);
   await page.goto('/app',{waitUntil:'commit'});
   await expect.poll(()=>api).toEqual(expect.arrayContaining(['/api/managed-wallet/config','/api/plot/v1/config']));
   // Nothing from the app has run: every chunk is still waiting.
   expect(held.pending).toBeGreaterThan(0);
   expect(api).not.toContain('/api/account/me');
   await held.release();
   await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
   expect(api.filter(path=>path==='/api/managed-wallet/config')).toHaveLength(1);
   expect(api.filter(path=>path==='/api/plot/v1/config')).toHaveLength(1);
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'arranque-sin-sesion',width);
  });

  test('con sesión: arranque al feed y requests en paralelo',async({page})=>{
   await signIn(page);
   const held=await hold(page,'**/chunks/**'),api=apiCalls(page);
   await page.goto('/app',{waitUntil:'commit'});
   await expect.poll(()=>api).toEqual(expect.arrayContaining(['/api/managed-wallet/config','/api/plot/v1/config','/api/account/me','/api/plot/v1/markets']));
   expect(held.pending).toBeGreaterThan(0);
   await held.release();
   await expect(page.locator('.phone-app[data-signed-in=true]')).toBeVisible();
   expect(api.filter(path=>path==='/api/account/me')).toHaveLength(1);
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'arranque-con-sesion',width);
  });

  test('primer toque con el SDK demorado continúa solo',async({page})=>{
   await fakeConfig(page);const held=await hold(page,chunk);
   await page.goto('/app');
   await page.getByRole('button',{name:managedLabel}).click();
   const loading=page.getByRole('button',{name:'Loading…'});
   await expect(loading).toBeVisible();await expect(loading).toBeDisabled();
   const box=await loading.boundingBox();expect(box&&box.height).toBeGreaterThanOrEqual(44);
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'primer-toque-cargando',width);
   expect(await stub(page)).toEqual({logins:0,prefetch:undefined});
   await held.release(withStub);
   await expect.poll(async()=>(await stub(page)).logins).toBe(1);
   expect((await stub(page)).prefetch).toBe(true);
   // One login for one tap, not one per state change.
   await page.waitForTimeout(300);
   expect((await stub(page)).logins).toBe(1);
  });

  test('un toque mientras se restaura la sesión espera y abre el login una sola vez',async({page,context,baseURL})=>{
   await fakeConfig(page);
   await context.addCookies([{name:'crossmint-refresh-token-x',value:'1',url:baseURL!}]);
   await page.addInitScript(()=>{(window as unknown as StubWindow).__stubHold=true;});
   const held=await hold(page,chunk);
   await page.goto('/app');
   // The restoring app already offers the button; it is not disabled.
   const managed=page.getByRole('button',{name:managedLabel});
   await expect(managed).toBeVisible();await expect(managed).toBeEnabled();
   await expect.poll(()=>held.pending).toBeGreaterThan(0);
   await managed.click();
   const loading=page.getByRole('button',{name:'Loading…'});
   await expect(loading).toBeVisible();
   const box=await loading.boundingBox();expect(box&&box.height).toBeGreaterThanOrEqual(44);
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'toque-restaurando',width);
   expect((await stub(page)).logins).toBe(0);
   // The SDK arrives and is still restoring: the tap keeps waiting.
   await held.release(withStub);
   await expect.poll(()=>page.evaluate(()=>typeof (window as unknown as StubWindow).__stubSettle)).toBe('function');
   await page.waitForTimeout(300);
   expect((await stub(page)).logins).toBe(0);
   await expect(loading).toBeVisible();
   // The restore finds no session: the tap that was waiting opens the login, once.
   await page.evaluate(()=>(window as unknown as StubWindow).__stubSettle!('logged-out'));
   await expect.poll(async()=>(await stub(page)).logins).toBe(1);
   await page.waitForTimeout(300);
   expect((await stub(page)).logins).toBe(1);
  });

  test('un toque mientras se restaura la sesión no abre el login si la sesión se restaura',async({page,context,baseURL})=>{
   await fakeConfig(page);
   await context.addCookies([{name:'crossmint-refresh-token-x',value:'1',url:baseURL!}]);
   await page.addInitScript(()=>{(window as unknown as StubWindow).__stubHold=true;});
   await page.route(chunk,withStub);
   await page.goto('/app');
   await page.getByRole('button',{name:managedLabel}).click();
   await expect(page.getByRole('button',{name:'Loading…'})).toBeVisible();
   await expect.poll(()=>page.evaluate(()=>typeof (window as unknown as StubWindow).__stubSettle)).toBe('function');
   // The session comes back, and later the user logs out: neither opens the modal by itself.
   await page.evaluate(()=>(window as unknown as StubWindow).__stubSettle!('ready'));
   await page.waitForTimeout(300);
   await page.evaluate(()=>(window as unknown as StubWindow).__stubSettle!('logged-out'));
   await page.waitForTimeout(500);
   expect((await stub(page)).logins).toBe(0);
  });

  test('con cookie de Crossmint pero la config apagada no se pide el chunk del SDK',async({page,context,baseURL})=>{
   await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{error:'Managed wallet is not configured.'}}));
   await context.addCookies([{name:'crossmint-refresh-token-x',value:'1',url:baseURL!}]);
   const chunks=chunkRequests(page),hosts=crossmintCalls(page);
   await page.goto('/app');
   await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
   await expect(page.getByRole('button',{name:managedLabel})).toHaveCount(0);
   await page.waitForLoadState('networkidle');await page.waitForTimeout(2000);
   expect(chunks).toEqual([]);expect(hosts).toEqual([]);
   expect(await noHorizontalScroll(page)).toBe(true);
  });

  test('con cookie de Crossmint y una clave sin prefijo ck_ no se pide el chunk del SDK',async({page,context,baseURL})=>{
   await page.route('**/api/managed-wallet/config',route=>route.fulfill({json:{provider:'crossmint',clientApiKey:'sk_live_not_a_client_key'}}));
   await context.addCookies([{name:'crossmint-refresh-token-x',value:'1',url:baseURL!}]);
   const chunks=chunkRequests(page);
   await page.goto('/app');
   await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
   await page.waitForLoadState('networkidle');await page.waitForTimeout(2000);
   expect(chunks).toEqual([]);
  });

  test('el SDK que falla no tumba la app',async({page})=>{
   await fakeConfig(page);await page.clock.install();const held=await hold(page,chunk);
   await page.goto('/app');
   await page.getByRole('button',{name:managedLabel}).click();
   await expect(page.getByRole('button',{name:'Loading…'})).toBeVisible();
   const alert=page.getByRole('alert');
   // The import is capped at 8 s; advance the fake clock until the cap fires.
   await expect(async()=>{await page.clock.runFor(2000);await expect(alert).toBeVisible({timeout:250});}).toPass();
   await expect(alert).toHaveText(RUNTIME_LOAD_ERROR);
   await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeEnabled();
   const retry=page.getByRole('button',{name:managedLabel});await expect(retry).toBeEnabled();
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'sdk-con-error',width);
   // The chunk arrives after the cap: tapping again continues from there.
   await held.release(withStub);
   await retry.click();
   await expect.poll(async()=>(await stub(page)).logins).toBe(1);
  });

  test('el SDK que no se descarga muestra el error y deja usar Phantom',async({page})=>{
   await fakeConfig(page);await page.route(chunk,route=>route.abort());
   await page.goto('/app');
   await page.getByRole('button',{name:managedLabel}).click();
   await expect(page.getByRole('alert')).toHaveText(RUNTIME_LOAD_ERROR);
   await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeEnabled();
   await expect(page.getByRole('button',{name:managedLabel})).toBeEnabled();
   expect(await noHorizontalScroll(page)).toBe(true);
  });

  test('sesión gestionada: el SDK llega sin remontar la app',async({page,context,baseURL})=>{
   await signIn(page);await fakeConfig(page);
   await context.addCookies([{name:'crossmint-refresh-token-x',value:'1',url:baseURL!}]);
   await page.addInitScript(()=>{(window as unknown as StubWindow).__stubStatus='ready';});
   // The paused clock keeps the 10 s poll out of the way, so request counts are exact.
   // pauseAt must land after install, which keeps ticking until it runs.
   const t0=new Date('2026-12-06T12:00:00Z');await page.clock.install({time:t0});await page.clock.pauseAt(new Date(t0.getTime()+60_000));
   const held=await hold(page,chunk),api=apiCalls(page),chunks=chunkRequests(page);
   await page.goto('/app');
   // The SDK is requested without a tap, and the first screen does not wait for it.
   await expect.poll(()=>chunks.length).toBeGreaterThan(0);
   await expect(page.locator('.phone-app[data-signed-in=true]')).toBeVisible();
   expect(await noHorizontalScroll(page)).toBe(true);
   await shot(page,'sesion-gestionada',width);
   await page.evaluate(()=>{document.querySelector('.phone-app')!.setAttribute('data-probe','1');});
   await quiet(()=>api.length);
   const before={me:api.filter(path=>path==='/api/account/me').length,config:api.filter(path=>path==='/api/plot/v1/config').length};
   expect(before.me).toBe(1);
   await held.release(withStub);
   await expect.poll(async()=>(await stub(page)).prefetch).toBe(false);
   await expect(page.locator('.phone-app[data-probe="1"][data-signed-in=true]')).toBeVisible();
   // Restoring a session never opens the login modal.
   expect((await stub(page)).logins).toBe(0);
   // The SDK arriving repeats no startup request. (Plot config is read twice by design of the feed, before the SDK:
   // once by useMarketProvider and once by the market controller; the entry read serves only the first.)
   expect(api.filter(path=>path==='/api/account/me')).toHaveLength(before.me);
   expect(api.filter(path=>path==='/api/plot/v1/config')).toHaveLength(before.config);
  });

  test('Phantom no usa timer en login ni perfil',async({page})=>{
   await fakeConfig(page);
   const watch=async()=>{
    await page.clock.install();
    // Added after the clock so it wraps the clock's own setInterval.
    await page.addInitScript(()=>{
     const w=window as unknown as {__intervals:unknown[];__mutations:number};w.__intervals=[];w.__mutations=0;
     const real=window.setInterval.bind(window);
     window.setInterval=((handler:TimerHandler,delay?:number,...rest:unknown[])=>{w.__intervals.push(delay);return real(handler,delay,...rest);}) as typeof window.setInterval;
    });
   };
   const still=async()=>{
    // Let the screen finish loading its data first: only a quiet screen is expected to stay still.
    await page.waitForLoadState('networkidle');
    await page.evaluate(()=>{const w=window as unknown as {__mutations:number};new MutationObserver(records=>{w.__mutations+=records.length;}).observe(document.getElementById('phone-root')!,{subtree:true,childList:true,attributes:true,characterData:true});});
    await page.clock.runFor(5000);
    return page.evaluate(()=>{const w=window as unknown as {__intervals:unknown[];__mutations:number};return {intervals:w.__intervals,mutations:w.__mutations};});
   };
   await watch();await page.goto('/app');
   await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
   const login=await still();
   expect(login.intervals).not.toContain(500);expect(login.mutations).toBe(0);
   await shot(page,'phantom-login',width);

   await signIn(page);await page.goto('/app#profile');await page.reload();
   await expect(page.getByRole('region',{name:'Connected accounts'})).toBeVisible();
   const profile=await still();
   expect(profile.intervals).not.toContain(500);expect(profile.mutations).toBe(0);
   await shot(page,'phantom-perfil',width);
  });

  test('Phantom que se registra tarde se detecta sin timer',async({page})=>{
   await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
   await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet:null,name:'Fixture',twitch:{id:'1',login:'viewer',displayName:'Viewer'},balance:0,bets:[],streamerChannels:[]}}));
   await page.route('**/api/channels',route=>route.fulfill({json:{channels:[]}}));
   // Frozen clock: only an event can tell the profile that Phantom appeared.
   const t0=new Date('2026-12-06T12:00:00Z');await page.clock.install({time:t0});await page.clock.pauseAt(t0);
   const deepLinks:string[]=[],challenges:string[]=[];
   await page.route('https://phantom.com/**',route=>{deepLinks.push(route.request().url());return route.fulfill({body:'phantom'});});
   await page.route('**/api/auth/challenge',route=>{challenges.push(route.request().url());return route.fulfill({status:500,json:{error:'fixture stop'}});});
   await page.goto('/app#profile');
   const connect=page.locator('.phone-connected-row').filter({hasText:'Phantom'}).getByRole('button',{name:'Connect'});
   await expect(connect).toBeVisible();
   await page.evaluate(()=>{
    (window as unknown as {phantom:unknown}).phantom={solana:{isPhantom:true,connect:async()=>({publicKey:{toString:()=>'FixtureWallet111111111111111111111111111111'}}),signMessage:async()=>{throw new Error('not reached');}}};
    window.dispatchEvent(new Event('load'));
   });
   await connect.click();
   // With Phantom detected the row signs in with the extension instead of leaving for the mobile app.
   await expect.poll(()=>challenges.length).toBe(1);
   expect(deepLinks).toEqual([]);
  });
 });
}
