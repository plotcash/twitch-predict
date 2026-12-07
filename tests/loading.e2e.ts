import {test,expect,type Page} from '@playwright/test';

const wallet='11111111111111111111111111111112';
const market={id:'1:slow',broadcasterId:'1',predictionId:'slow',marketIdentity:'d'.repeat(64),title:'Will they win this round?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'60'},{id:'no',label:'No',optionIndex:1,stake:'40'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'};

/** A signed-in viewer whose market list waits for the returned function. */
async function slowMarkets(page:Page,markets:unknown[]){
 let release!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve;});
 await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet,name:'Fixture',balance:0,bets:[],streamerChannels:[]}}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/config'))return route.fulfill({json:{id:'solana-devnet',network:'devnet',execution:'solana',asset:{id:'PLOT',symbol:'PLOT',decimals:0},program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'}});
  if(path.endsWith('/account'))return route.fulfill({json:{wallet,balance:'3000',readStatus:'finalized',positions:[]}});
  if(path.endsWith('/markets')){await waiting;return route.fulfill({json:{markets}});}
  return route.fulfill({json:{packages:[]}});
 });
 return release;
}

for(const width of [360,320,700])test(`market placeholders keep the place of the real cards at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:740});
 const release=await slowMarkets(page,[market]);
 await page.goto('/app#markets');
 const loading=page.getByRole('status').filter({hasText:'Loading markets…'});
 await expect(loading).toBeVisible();
 await expect(page.getByText('No markets available.')).toHaveCount(0);
 await expect(loading.locator('i').first()).toHaveCSS('animation-timing-function','ease-in-out');
 // The lazy panel's Suspense fallback shows the same placeholders first; measure the panel's own, once its wallet notice sits above the feed.
 await expect(page.getByRole('status').filter({hasText:'To bet with this wallet'})).toBeVisible();
 await expect(loading.locator('.phone-market').first()).toBeVisible();
 const placeholder=await loading.locator('.phone-market').first().boundingBox();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await page.screenshot({path:`test-results/loading-${width}.png`});
 release();
 await expect(page.getByRole('heading',{name:market.title})).toBeVisible();
 await expect(loading).toHaveCount(0);
 await page.locator('.phone-market').first().evaluate(card=>Promise.all(card.getAnimations().map(a=>a.finished)));
 const card=await page.locator('.phone-market').first().boundingBox();
 await page.screenshot({path:`test-results/loaded-${width}.png`});
 expect(Math.abs(card!.y-placeholder!.y)).toBeLessThanOrEqual(1);
 expect(Math.abs(card!.width-placeholder!.width)).toBeLessThanOrEqual(1);
 // A longer question may add a line; a one-line one matches.
 if(width===700)expect(Math.abs(card!.height-placeholder!.height)).toBeLessThanOrEqual(2);
});

test('an empty list is announced only after the server answers, and reduced motion stops the pulse',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 const release=await slowMarkets(page,[]);
 await page.goto('/app#markets');
 const loading=page.getByRole('status').filter({hasText:'Loading markets…'});
 await expect(loading).toBeVisible();
 await expect(loading.locator('i').first()).toHaveCSS('animation-name','none');
 release();
 await expect(page.getByText('No markets available.')).toBeVisible();
 await expect(loading).toHaveCount(0);
});
