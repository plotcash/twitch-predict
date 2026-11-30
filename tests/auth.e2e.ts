import {test,expect,chromium} from '@playwright/test';
import {mkdtemp,rm,cp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {phantomProvider,testWallet,signIn} from './fixtures/phantom.js';
const base=process.env.APP_URL??'http://twitch-predict.localhost:1358';
test.skip(process.env.MARKET_MODE==='solana','Offchain entry');
test('install → Phantom signature → automatic extension link → dashboard; same wallet resolves the same account in another browser',async({browser})=>{
  const profile=await mkdtemp(`${tmpdir()}/phantom-install-`);const extension=resolve(profile,'extension');await cp(resolve('extension'),extension,{recursive:true});
  // Only the deployment URL changes; wallet verification and extension messaging use production code.
  for(const file of ['background.js','popup.js','app-config.js']){const path=resolve(extension,file);await writeFile(path,(await readFile(path,'utf8')).replaceAll('http://twitch-predict.localhost:1356',base));}
  const context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
  try{
    const wallet=await phantomProvider(context);const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
    await expect.poll(()=>context.pages().find(p=>p.url().includes('/app#flow='))?.url(),{timeout:15000}).toBeTruthy();
    const entry=context.pages().find(p=>p.url().includes('/app#flow='))!;await entry.reload();
    await entry.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await entry.waitForURL(`${base}/app#markets`);
    await expect(entry.locator('.phone-app')).toHaveAttribute('data-signed-in','true');
    const web=await entry.evaluate(async()=>{const r=await fetch('/api/points/me',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return r.json();});
    const ext=await worker.evaluate(async url=>{const s=await (globalThis as unknown as {chrome:{storage:{local:{get(keys:string[]):Promise<{pointsToken:string;bridgeToken:string;pendingAuth:unknown}>}}}}).chrome.storage.local.get(['pointsToken','bridgeToken','pendingAuth']);const r=await fetch(`${url}/api/points/me`,{headers:{Authorization:`Bearer ${s.pointsToken}`}});return {account:await r.json(),paired:!!s.bridgeToken,pending:s.pendingAuth};},base);
    expect(ext.account.id).toBe(web.id);expect(ext.account.wallet).toBe(wallet.address);expect(ext.paired).toBe(true);expect(ext.pending).toBeNull();
    const id=new URL(worker.url()).host;const popup=await context.newPage();await popup.goto(`chrome-extension://${id}/popup.html`);await expect(popup.locator('#login')).toBeHidden();
    // The same wallet in a fresh browser resolves to the same Plot account.
    const otherContext=await browser.newContext();try{const other=await otherContext.newPage();await phantomProvider(other,wallet);await other.goto(`${base}/app`);await other.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await other.waitForURL(`${base}/app#markets`);const again=await other.evaluate(async()=>{const r=await fetch('/api/points/me',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return r.json();});expect(again.id).toBe(web.id);}finally{await otherContext.close();}
    await entry.screenshot({path:'test-results/phantom-linked-dashboard.png',fullPage:true});
  }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
test('missing Phantom and a rejected connection keep the user signed out without creating an account',async({page})=>{
  await page.goto('/app');await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await expect(page.getByRole('link',{name:'Instalar Phantom'})).toBeVisible();expect(await page.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();
  await phantomProvider(page,testWallet(),true);await page.reload();await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Cancelaste');expect(await page.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();
  await page.screenshot({path:'test-results/phantom-canceled.png',fullPage:true});
});
test('login uses a server challenge; a forged signature cannot create a session or grant points',async({page})=>{
  await page.goto('/app');const wallet=testWallet();
  const result=await page.evaluate(async address=>{const c=await(await fetch('/api/auth/challenge',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({address})})).json();const r=await fetch('/api/auth/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({challengeId:c.challengeId,signature:btoa(String.fromCharCode(...new Uint8Array(64)))})});return {status:r.status,body:await r.json()};},wallet.address);
  expect(result.status).toBe(400);expect(result.body.token).toBeUndefined();expect(result.body.error).toContain('firma');
  await signIn(page);await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true');
});

test('cross-site document links can open consoles while API requests stay blocked',async({request})=>{
  const headers={'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document'};
  expect((await request.get('/',{headers})).status()).toBe(200);
  expect((await request.get('/api/pair',{headers})).status()).toBe(403);
  expect((await request.post('/api/points/bet',{headers,data:{}})).status()).toBe(403);
});
