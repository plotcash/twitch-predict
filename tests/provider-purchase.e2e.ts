import {test,expect} from '@playwright/test';

test('the mobile app uses another asset and resumes its hosted purchase after reload',async({page})=>{
 await page.setViewportSize({width:320,height:700});
 const wallet='11111111111111111111111111111111';
 await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'viewer',name:'Viewer',wallet,streamerChannels:[]}}));
 await page.route('**/api/plot/v1/config',route=>route.fulfill({json:{
  id:'service',network:'sandbox',execution:'handoff',
  asset:{id:'credit',symbol:'ABC',decimals:2},handoffOrigins:['https://checkout.example'],
 }}));
 await page.route('**/api/plot/v1/account',route=>route.fulfill({json:{wallet,balance:'1250',readStatus:'finalized',positions:[]}}));
 await page.route('**/api/plot/v1/packages',route=>route.fulfill({json:{
  offers:[{id:'starter',amount:'2500',methods:[{id:'card',label:'Card',price:'€4.25'}]}],
 }}));
 let starts=0;
 await page.route('**/api/plot/v1/purchases',route=>{
  starts++;
  expect(route.request().postDataJSON()).toEqual({offer:'starter',method:'card'});
  expect(route.request().headers()['idempotency-key']).toBeTruthy();
  return route.fulfill({json:{id:'purchase-1',mode:'handoff',status:'prepared',url:'https://checkout.example/session'}});
 });
 await page.route('**/api/plot/v1/purchases/purchase-1',route=>route.fulfill({json:{id:'purchase-1',mode:'handoff',status:'confirmed'}}));
 await page.goto('/app#balance');
 await expect(page.locator('#own-balance')).toContainText('12.5 ABC');
 await page.getByRole('radio',{name:'25 ABC'}).check();
 await expect(page.getByRole('radio',{name:'Card · €4.25'})).toBeChecked();
 await expect(page.getByRole('radio',{name:/Phantom|USDC/})).toHaveCount(0);
 await page.getByRole('button',{name:'Start purchase'}).click();
 await expect(page.getByRole('link',{name:'Continue to payment'})).toHaveAttribute('href','https://checkout.example/session');
 await page.reload();
 await page.getByRole('button',{name:'Check purchase'}).click();
 await expect(page.getByRole('status').filter({hasText:'Purchase confirmed.'})).toBeVisible();
 expect(starts).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
