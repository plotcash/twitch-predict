import {test,expect,type Page} from '@playwright/test';
import {phantomProvider,testWallet,signIn} from './fixtures/phantom.js';
test('Phantom login resolves to the same Plot account in a fresh browser context',async({page,browser})=>{
  const wallet=testWallet();
  const login=async(entry:Page)=>{
    await phantomProvider(entry,wallet);await entry.goto('/app');
    await entry.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await entry.waitForURL('**/app#markets');
    await expect(entry.locator('.phone-app')).toHaveAttribute('data-signed-in','true');
    return entry.evaluate(async()=>{const r=await fetch('/api/account/me',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return r.json();});
  };
  const first=await login(page);expect(first.wallet).toBe(wallet.address);
  const other=await browser.newContext({baseURL:new URL(page.url()).origin});
  try{expect((await login(await other.newPage())).id).toBe(first.id);}finally{await other.close();}
});
test('missing Phantom and a rejected connection keep the user signed out without creating an account',async({page})=>{
  await page.goto('/app');await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await expect(page.getByRole('link',{name:'Install Phantom'})).toBeVisible();expect(await page.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();
  await phantomProvider(page,testWallet(),true);await page.reload();await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await expect(page.getByRole('alert')).toContainText('You canceled');expect(await page.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();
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

test('login card heading is one readable label, not "plot" glued to the title',async({page})=>{
  for(const width of [360,320]){
    await page.setViewportSize({width,height:740});await page.goto('/app');
    const heading=page.locator('.phone-sign-in .auth-progress');
    await expect(heading).toHaveText('Account and dashboard');
    expect(await heading.evaluate(el=>el.textContent)).not.toContain('plotAccount');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/issue/login-${width}.png`});
  }
});
