import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {signIn} from './fixtures/phantom.js';
test.use({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
test('touch landing previews a prediction and joins the waitlist',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Pick win',exact:true}).tap();await expect(page.getByLabel('Sample prediction').getByRole('status')).toContainText('You picked win');await page.getByRole('textbox',{name:'Join the waitlist'}).fill(`mobile-${randomUUID()}@example.com`);await page.getByRole('button',{name:'Join the waitlist'}).tap();await expect(page.getByRole('form',{name:'Waitlist'}).getByRole('status')).toContainText('You’re on the list');
});
test('a failed account read offers a retry instead of the sign-in screen',async({page})=>{
 let fail=true;await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 await page.route('**/api/account/me',route=>fail?route.fulfill({status:500,json:{error:'Account unavailable'}}):route.fulfill({json:{id:'account',name:'Viewer',wallet:'7'.repeat(32),twitch:null,google:null,streamerChannels:[],bets:[],ledger:[]}}));
 await page.goto('/app#profile');const retry=page.getByRole('button',{name:'Retry'});await expect(retry).toBeVisible();await expect(page.getByRole('region',{name:'Sign in'})).toHaveCount(0);
 expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
 fail=false;await retry.tap();await expect(page.locator('.phone-profile-stats')).toBeVisible();await expect(page.getByRole('navigation',{name:'Sections'}).getByRole('button')).toHaveCount(3);
});
test('app entry, profile and landing fit all content breakpoints',async({page})=>{for(const path of ['/','/app','/app#profile']){await page.goto(path);for(const width of [320,360,390,700,768,1024,1440]){await page.setViewportSize({width,height:800});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}}});

test('bet tabs slide the selected indicator on touch and keep it visible with reduced motion',async({page})=>{
 await signIn(page);
 const tabs=page.getByRole('group',{name:'View bets'});
 const indicator=tabs.locator('.phone-feed-indicator');
 await expect(indicator).toBeVisible();
 await expect(indicator).toHaveAttribute('aria-hidden','true');
 await expect(indicator).toHaveCSS('transition-property','left, width');
 await expect(indicator).toHaveCSS('transition-duration','0.35s, 0.35s');
 for(const width of [360,320,700,1440]){
  await page.setViewportSize({width,height:800});
  for(const name of ['My bets','Active']){
   const button=tabs.getByRole('button',{name,exact:true});
   await button.tap();
   await expect(button).toHaveAttribute('aria-pressed','true');
   await expect.poll(async()=>{
    const selected=await button.boundingBox(),line=await indicator.boundingBox();
    return !!selected&&!!line&&Math.abs(line.x-selected.x)<1&&Math.abs(line.width-selected.width)<1;
   }).toBe(true);
   expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
   await page.screenshot({path:`test-results/bet-tabs-${width}-${name==='Active'?'active':'own'}.png`});
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }
 await page.emulateMedia({reducedMotion:'reduce'});
 await expect(indicator).toHaveCSS('transition-duration','0s');
 await tabs.getByRole('button',{name:'My bets',exact:true}).tap();
 await expect(indicator).toBeVisible();
 const selected=await tabs.getByRole('button',{name:'My bets',exact:true}).boundingBox();
 expect(Math.abs((await indicator.boundingBox())!.x-selected!.x)).toBeLessThan(1);
 await expect(page.getByText('No bets yet.',{exact:true})).toBeVisible();
});
