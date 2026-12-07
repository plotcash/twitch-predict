import {test,expect,type Page} from '@playwright/test';

// Session by token, as in tests/mobile-responsive.e2e.ts: the account and the PLOT reads are faked here.
test.use({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
const wallet='7'.repeat(32);
const account={id:'account',name:'Viewer',wallet,twitch:null,google:null,streamerChannels:[],bets:[],ledger:[]};
const plotAccount={wallet,balance:'0',readStatus:'finalized',positions:[]};

const session=async(page:Page,plotStatus:number)=>{
 const me={calls:0};
 await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 await page.route('**/api/account/me',route=>++me.calls===1||plotStatus===200?route.fulfill({json:account}):route.fulfill({status:401,json:{error:'Invalid session. Sign in again.'}}));
 await page.route('**/api/plot/v1/account**',route=>plotStatus===200?route.fulfill({json:plotAccount}):route.fulfill({status:401,json:{error:'Invalid session. Sign in again.'}}));
 return me;
};

test('the session is read on load and then once a minute, not every 10 s',async({page})=>{
 await page.clock.install();
 const me=await session(page,200);
 await page.goto('/app#markets');
 await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true');
 expect(me.calls).toBe(1);
 // The next read is due 60 s after the first one ended, so it cannot be later than this instant plus 60 s.
 const start=await page.evaluate(()=>Date.now());
 await page.clock.pauseAt(start+100);
 for(const at of [10_000,20_000,30_000]){await page.clock.runFor(at-(await page.evaluate(()=>Date.now())-start));expect(me.calls,`no read at ${at/1000} s`).toBe(1);}
 await page.clock.runFor(60_000-(await page.evaluate(()=>Date.now())-start));
 await expect.poll(()=>me.calls).toBe(2);
});

test('a 401 from the PLOT account read re-reads the session at once and shows that it ended',async({page})=>{
 await page.clock.install();
 const me=await session(page,401);
 await page.goto('/app#markets');
 // The clock never reaches the 60 s poll here: only the 401 can trigger the second read.
 await expect(page.getByRole('status').filter({hasText:'Your session ended. Sign in again.'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Sign in'})).toBeVisible();
 expect(me.calls).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
});
