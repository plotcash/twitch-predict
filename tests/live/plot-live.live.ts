import {test,expect,chromium,type Browser,type BrowserContext,type Page,type Request} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,rmSync} from 'node:fs';
import {profileDir} from './profiles.js';
import {BET_FAILURE,assertPlaced,betOutcome,crossmintFailure,stakeLabel} from './bet-step.js';

// Full market lifecycle against a deployed Plot, with two real signed-in browsers:
// the streamer creates and closes; the viewer bets through the Crossmint wallet and is paid by the worker.
// With a single bettor only one side has bets, so the market must be canceled and refunded without fees.
const base=(process.env.PLOT_LIVE_URL??'https://plot.cash').replace(/\/$/,'');
const streamerCdp=process.env.PLOT_STREAMER_CDP,viewerCdp=process.env.PLOT_VIEWER_CDP;
const runs=Math.max(1,Number(process.env.PLOT_LIVE_RUNS??1));
// Each fee is 2% rounded down, so below 50 PLOT it would be 0 anyway and the refund would prove nothing.
const amount=process.env.PLOT_LIVE_AMOUNT??'50';
if(!/^\d+$/.test(amount)||Number(amount)<50)throw new Error('PLOT_LIVE_AMOUNT must be a whole number of at least 50');
const windowSeconds=process.env.PLOT_LIVE_WINDOW??'120';


// A new device makes Crossmint email a code first. The suite taps "Send code" itself; whoever reads
// the email writes the code to PLOT_LIVE_OTP_FILE (never committed) or types it in the viewer window.
const otpFile=process.env.PLOT_LIVE_OTP_FILE;
async function answerCodePrompt(page:Page){
 for(const frame of page.frames()){
  const send=frame.getByRole('button',{name:/^send code$/i});
  if(await send.count()&&await send.first().isVisible()){await send.first().click();console.log('[live] tapped "Send code"');return 'sent';}
 }
 if(!otpFile||!existsSync(otpFile))return 'waiting';
 const code=readFileSync(otpFile,'utf8').trim();if(!/^\d{4,8}$/.test(code))return 'waiting';
 for(const frame of page.frames()){
  const field=frame.locator('input[autocomplete="one-time-code"], input[inputmode="numeric"], input[type="tel"]').first();
  if(await field.count()&&await field.isVisible()){await field.click();await page.keyboard.type(code,{delay:80});rmSync(otpFile);console.log('[live] entered the emailed code');return 'entered';}
 }
 return 'waiting';
}

const opened:{browser?:Browser,context?:BrowserContext}[]=[];
let streamer:Page,viewer:Page;
// One connection for every run: each new CDP connection needs another approval, and a failed run would restart the worker.
test.describe.configure({mode:'serial'});

async function plotPage(role:'streamer'|'viewer',cdp:string|undefined){
 let context:BrowserContext;
 // Chrome and Dia ask to approve each debugging connection; bring the app forward so the prompt is visible.
 const app=process.env[role==='streamer'?'PLOT_STREAMER_APP':'PLOT_VIEWER_APP'];
 if(cdp&&app&&process.platform==='darwin')execFileSync('osascript',['-e',`tell application "${app.replace(/"/g,'')}" to activate`]);
 if(cdp){const browser=await chromium.connectOverCDP(cdp,{timeout:5*60_000});opened.push({browser});context=browser.contexts()[0];if(!context)throw new Error(`${role}: the browser has no open window`);}
 else{context=await chromium.launchPersistentContext(profileDir(role),{headless:process.env.PLOT_LIVE_HEADED!=='1',viewport:{width:390,height:844}});opened.push({context});}
 const page=await context.newPage();
 await page.setViewportSize({width:390,height:844});
 await page.goto(`${base}/app`);
 return page;
}

function timeline(page:Page){
 const rows:string[]=[];const started=Date.now(),marks:Record<string,number>={};
 const track=async(r:Request)=>{
  const url=r.url();if(!/\/api\/plot\/|crossmint/.test(url)||r.method()==='OPTIONS'||r.method()==='GET'&&!/managed-intents/.test(url))return;
  const res=await r.response().catch(()=>null);const t=r.timing();
  rows.push(`${String(Date.now()-started).padStart(6)}ms  ${r.method()} ${res?.status()??'—'} ${Math.round(t.responseEnd)}ms  ${url.replace(base,'').split('?')[0]}`);
  const failed=res?await crossmintFailure(url,res.status(),()=>res.text()):null;if(failed)rows.push(`        ${failed}`);
  // First time each stage completes, measured from the click on the option.
  const stage=/\/approvals$/.test(url)?'signed':/\/managed-intents\/[^/]+\/submit$/.test(url)?'submitted':/\/managed-intents$/.test(url)?'prepared':null;
  if(stage&&!(stage in marks))marks[stage]=Date.now()-started;
 };
 page.on('requestfinished',track);page.on('requestfailed',track);
 return {rows,marks,started,stop:()=>{page.off('requestfinished',track);page.off('requestfailed',track);}};
}

async function step<T>(name:string,fn:()=>Promise<T>):Promise<T>{
 const t0=Date.now();const value=await test.step(name,fn);
 test.info().annotations.push({type:'timing',description:`${name}: ${Date.now()-t0} ms`});
 return value;
}

test.beforeAll(async()=>{
 streamer=await plotPage('streamer',streamerCdp);viewer=await plotPage('viewer',viewerCdp);
 await expect(streamer.getByRole('region',{name:'Streamer console'}),'the streamer browser must be signed in as a streamer').toBeVisible({timeout:60_000});
});

test.afterAll(async()=>{
 await streamer?.close().catch(()=>{});await viewer?.close().catch(()=>{});
 // For CDP this only disconnects: the user's own browsers stay open.
 for(const {browser,context} of opened)await (browser??context)?.close().catch(()=>{});
});

for(let run=1;run<=runs;run++)test(`market lifecycle #${run}: create, bet ${amount} PLOT, close, void, refund`,async()=>{
 const title=`Live e2e ${new Date().toISOString().slice(0,19)} #${run}`;
 const panel=streamer.getByRole('region',{name:'Streamer console'});
 const managed=panel.locator('.phone-manager-chain-market',{hasText:title});

 await step('streamer creates the market',async()=>{
  if(await panel.getByRole('button',{name:'Create market'}).isVisible())await panel.getByRole('button',{name:'Create market'}).click();
  await streamer.getByLabel('Question').fill(title);
  await streamer.getByLabel('Option 1').fill('Sí');await streamer.getByLabel('Option 2').fill('No');
  await streamer.getByLabel('Betting window (seconds)').fill(windowSeconds);
  await streamer.locator('#plot-market-composer').getByRole('button',{name:'Create market'}).click();
  await expect(managed.locator('.phone-status')).toHaveText('Bets open',{timeout:90_000});
 });

 const card=viewer.locator('.phone-market',{hasText:title});
 await step('viewer sees the market open',async()=>{
  await expect(async()=>{await viewer.reload();await expect(card.getByRole('button',{name:/Sí/})).toBeEnabled({timeout:15_000});}).toPass({timeout:90_000});
 });

 const bet=timeline(viewer);
 try{
  await step(`viewer bets ${amount} PLOT on Sí`,async()=>{
   await card.getByRole('button',{name:/Sí/}).click();
   await viewer.getByLabel('PLOT to bet').fill(amount);
   await expect(viewer.locator('.phone-bet-estimate')).toContainText(`If nobody bets against you${amount} PLOT back`);
   await viewer.getByRole('button',{name:/Confirm bet/}).click();
   const failure=viewer.locator(BET_FAILURE),label=stakeLabel(amount);
   const placed=card.getByRole('button',{name:/Sí/}).locator('.phone-outcome-stake',{hasText:label});
   // On a new device Crossmint first asks for an emailed code: someone has to tap "Send code"
   // and enter it in the viewer window, so the wait is longer and says so once.
   let asked=false;
   const deadline=Date.now()+300_000;let outcome=await betOutcome(failure,placed);
   while(outcome==='waiting'&&Date.now()<deadline){
    if(await viewer.getByText("Confirm it's you").count()){
     if(!asked){asked=true;console.log(`[live] new device: Crossmint asks for an emailed code${otpFile?` (write it to ${otpFile})`:' (type it in the viewer window)'}`);test.info().annotations.push({type:'new-device',description:'Crossmint asked for an emailed code'});}
     await answerCodePrompt(viewer);
    }
    await viewer.waitForTimeout(1000);outcome=await betOutcome(failure,placed);
   }
   assertPlaced(outcome,label,300);
   bet.marks.confirmed=Date.now()-bet.started;
  });
 }finally{bet.stop();
  // The agreed targets: click → signed ≤ 5 s and click → confirmed ≤ 7 s (median of 3 runs).
  for(const [stage,ms] of Object.entries(bet.marks))test.info().annotations.push({type:'bet-stage',description:`click → ${stage}: ${ms} ms`});
 await test.info().attach('bet-requests.txt',{body:bet.rows.join('\n'),contentType:'text/plain'});}

 await step('the bet appears in My bets',async()=>{
  await viewer.getByRole('group',{name:'View bets'}).getByRole('button',{name:'My bets'}).click();
  const receipt=viewer.getByRole('group',{name:`Your bet on ${title}`});
  await expect(receipt).toBeVisible({timeout:60_000});
  await expect(receipt.getByText(`${amount} PLOT`,{exact:true})).toBeVisible();
 });

 await step('streamer closes bets and the one-sided market is canceled',async()=>{
  await managed.getByRole('button',{name:'Close bets'}).click();
  // Nobody picks a winner: once the lock is final, the worker cancels on its own.
  await expect(managed.locator('.phone-status')).toHaveText('Canceled',{timeout:150_000});
  await expect(managed.getByText('Canceled · every bet was refunded')).toBeVisible();
 });

 await step('the full refund arrives on its own, without fees',async()=>{
  const own=viewer.getByRole('article',{name:`Resolution of ${title}`});
  const row=(label:string)=>own.locator('dt',{hasText:label}).locator('xpath=following-sibling::dd[1]');
  await expect(async()=>{await viewer.reload();await viewer.getByRole('group',{name:'View bets'}).getByRole('button',{name:'My bets'}).click();await expect(row('Total payout (refund)')).toHaveText(`${amount} PLOT`,{timeout:15_000});}).toPass({timeout:90_000});
  await expect(row('Net')).toHaveText('0 PLOT');
  await expect(row('Streamer / treasury fee')).toHaveText('0 PLOT / 0 PLOT');
  await expect(own.getByText('Refund added to your balance')).toBeVisible({timeout:120_000});
 });
});
