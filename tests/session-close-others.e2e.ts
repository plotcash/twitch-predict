import {test,expect,type Browser,type Page} from '@playwright/test';
import {mkdir,readFile} from 'node:fs/promises';
import {phantomProvider,testWallet} from './fixtures/phantom.js';
import {testDatabaseUrl} from './fixtures/database.js';
import {Database} from '../src/cloud/database.js';
import {tokenHash} from '../src/cloud/accounts.js';

const phone={viewport:{width:360,height:800},isMobile:true,hasTouch:true};
test.use(phone);
const NOTICE='Your session ended. Sign in again.';
type Wallet=ReturnType<typeof testWallet>;

const device=async(browser:Browser,page:Page)=>browser.newContext({baseURL:new URL(page.url()).origin,...phone});
const signIn=async(page:Page,wallet:Wallet)=>{
 await page.goto('/app');await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await page.waitForURL('**/app#markets');
 await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true');
 return wallet;
};
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);
const signInRegion=(page:Page)=>page.getByRole('region',{name:'Sign in'});
const notice=(page:Page)=>page.getByRole('status').filter({hasText:NOTICE});
const shot=async(page:Page,name:string)=>{await mkdir('test-results/issue',{recursive:true});await page.screenshot({path:`test-results/issue/${name}.png`});};

test('closing other devices signs the other one out with a notice and keeps its pending operations',async({page,browser})=>{
 const wallet=testWallet();
 await phantomProvider(page,wallet);await signIn(page,wallet);
 const other=await device(browser,page);
 try{
  const second=await other.newPage();await phantomProvider(second,wallet);await signIn(second,wallet);
  await second.evaluate(()=>localStorage.setItem('plot.managed.intent.v1.x','pending'));

  await page.goto('/app#profile');
  const button=page.getByRole('button',{name:'Sign out other devices'});
  for(const width of [360,320]){
   await page.setViewportSize({width,height:800});await button.scrollIntoViewIfNeeded();
   expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
   expect(await fits(page)).toBe(true);
   await shot(page,`profile-sign-out-others-${width}`);
  }
  await page.setViewportSize({width:360,height:800});

  // The button stays disabled and says so while the request is in flight; no confirmation step.
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/account/sessions/close-others',async route=>{await held;await route.continue();});
  await button.click();
  await expect(page.getByRole('button',{name:'Signing out…'})).toBeDisabled();
  release();
  await expect(page.getByRole('status').filter({hasText:'Signed out 1 other device.'})).toBeVisible();
  await page.unroute('**/api/account/sessions/close-others');
  for(const width of [360,320]){await page.setViewportSize({width,height:800});expect(await fits(page)).toBe(true);await shot(page,`signed-out-others-${width}`);}
  await page.setViewportSize({width:360,height:800});

  await page.reload();await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true');

  await second.reload();
  await expect(signInRegion(second)).toBeVisible();await expect(notice(second)).toBeVisible();
  expect(await second.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();
  expect(await second.evaluate(()=>localStorage.getItem('plot.managed.intent.v1.x'))).toBe('pending');
  expect(await fits(second)).toBe(true);
  await shot(second,'session-ended-360');
  await second.setViewportSize({width:320,height:800});expect(await fits(second)).toBe(true);await shot(second,'session-ended-320');
  await second.setViewportSize({width:360,height:800});

  // Nothing else is signed in now: the second device's session is already gone.
  await page.goto('/app#profile');await page.getByRole('button',{name:'Sign out other devices'}).click();
  await expect(page.getByRole('status').filter({hasText:'No other devices were signed in.'})).toBeVisible();

  await signIn(second,wallet);await expect(notice(second)).toHaveCount(0);

  const fresh=await device(browser,page);
  try{const first=await fresh.newPage();await first.goto('/app');await expect(signInRegion(first)).toBeVisible();await expect(notice(first)).toHaveCount(0);}finally{await fresh.close();}

  await page.getByRole('button',{name:'Log out'}).click();
  await expect(signInRegion(page)).toBeVisible();await expect(notice(page)).toHaveCount(0);
 }finally{await other.close();}
});

test('an expired session returns to sign in with the notice',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 const wallet=testWallet();
 await phantomProvider(page,wallet);await signIn(page,wallet);
 await page.evaluate(()=>localStorage.setItem('plot.managed.intent.v1.x','pending'));
 const token=(await page.evaluate(()=>localStorage.getItem('pointsToken')))!;
 const database=new Database(testDatabaseUrl!,(await readFile('.e2e-fixtures/namespace','utf8')).trim(),{env:{}});
 try{
  const {rowCount}=await database.query(`UPDATE plot_private.account_sessions SET last_used_at=now()-interval '721 hours' WHERE namespace=$1 AND token_hash=$2`,[database.namespace,tokenHash(token)]);
  expect(rowCount).toBe(1);
 }finally{await database.close();}
 await page.reload();
 await expect(signInRegion(page)).toBeVisible();await expect(notice(page)).toBeVisible();
 expect(await page.evaluate(()=>localStorage.getItem('plot.managed.intent.v1.x'))).toBe('pending');
});
