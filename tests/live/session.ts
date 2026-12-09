import {test,expect,chromium,type Browser,type BrowserContext,type Locator,type Page,type Request} from '@playwright/test';
import {closeShims,shimCdp} from './cdp-shim.js';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,rmSync,statSync} from 'node:fs';
import {profileDir,type LiveRole} from './profiles.js';
import {BET_FAILURE,assertPlaced,betOutcome,crossmintFailure} from './bet-step.js';
import {parseMarkets,type LiveMarket} from './markets.js';
import {accountsPath,emailOf,insideRepo,loadAccounts,openToOthers} from './accounts.js';
import {CLOCK_SKEW_MS,findCode,readMails,waitForCode} from './inbox.js';
import {INVALID_CODE,OTP_FIELD,ensureSignedIn,resendCode,typeCode,type SignIn} from './sign-in.js';
import {textIn,visibleIn} from './frames.js';

// What every live spec shares: the signed-in browsers (streamer, viewer and, for Byte, the counterparty), the step timings, the emailed code and what the app reads.
export const base=(process.env.PLOT_LIVE_URL??'https://plot.cash').replace(/\/$/,'');

// The accounts file (tests/live/accounts.ts): each role's email and the mailbox its Crossmint codes reach. Checked when a spec loads.
export const accounts=loadAccounts(accountsPath());
/** Per page: the role's email, the codes already typed, when the last code was asked for and whether one was typed since. */
type Mailbox={email:string;used:Set<string>;sentAt:number;readAt:number;entered:boolean};
const mailboxes=new WeakMap<Page,Mailbox>();

/** For a role without email: what to fix, naming the file but never its contents. */
const missingEmail=(role:LiveRole)=>({missing:accounts?`${accountsPath()} has no emails.${role}`:`no accounts file at ${accountsPath()} (see tests/live/README.md)`});

// A new device makes Crossmint email a code first ("Confirm it's you"). The suite taps "Send code" itself and reads the
// code from the role's mailbox; PLOT_LIVE_OTP_FILE (never committed) still works for a code someone else reads.
export const otpFile=process.env.PLOT_LIVE_OTP_FILE;
if(otpFile&&insideRepo(otpFile))throw new Error(`PLOT_LIVE_OTP_FILE (${otpFile}) is inside the repository: keep the emailed code outside it`);
/** The code in PLOT_LIVE_OTP_FILE, or null. A file others can read fails, like the accounts file: write it with umask 077. */
function readOtpFile():string|null{
 if(!otpFile||!existsSync(otpFile))return null;
 if(openToOthers(otpFile)){rmSync(otpFile);throw new Error(`PLOT_LIVE_OTP_FILE (${otpFile}) was readable by other users, so the code was discarded: write it with umask 077 (chmod 600)`);}
 const value=readFileSync(otpFile,'utf8').trim();
 return /^\d{4,8}$/.test(value)?value:null;
}
export async function answerCodePrompt(page:Page){
 const mailbox=mailboxes.get(page);
 for(const frame of page.frames()){
  const send=frame.getByRole('button',{name:/^send code$/i});
  if(await send.count()&&await send.first().isVisible()&&await send.first().click({timeout:10_000}).then(()=>true,()=>false)){if(mailbox){mailbox.sentAt=Date.now();mailbox.entered=false;}console.log('[live] tapped "Send code"');return 'sent';}
 }
 // A rejected code: ask for a new one; the mailbox skips the codes already typed.
 if(mailbox?.entered&&await textIn(page,INVALID_CODE)){
  if(await resendCode(page)){mailbox.sentAt=Date.now();mailbox.entered=false;console.log('[live] Crossmint rejected the code: asked for a new one');return 'sent';}
  return 'waiting';
 }
 // Crossmint may send the code on its own and show only the field: count from a minute before the field showed up.
 const field=await visibleIn(page,`${OTP_FIELD}, input[type="tel"]`);
 if(mailbox&&!mailbox.sentAt&&field)mailbox.sentAt=Date.now()-60_000;
 // An empty field after a code went in, with no rejection, is a later prompt: read the mailbox again.
 if(mailbox?.entered&&field&&await field.inputValue().catch(()=>'x')===''&&!await textIn(page,INVALID_CODE)){mailbox.entered=false;mailbox.sentAt=Date.now()-60_000;}
 let code:string|null=null,fromFile=false;
 const fileCode=readOtpFile();if(fileCode){code=fileCode;fromFile=true;}
 if(!code&&accounts?.inbox&&mailbox?.sentAt&&!mailbox.entered&&Date.now()-mailbox.readAt>=5000){
  mailbox.readAt=Date.now();
  const mails=await readMails(accounts.inbox,mailbox.email,mailbox.sentAt).catch((error:Error)=>{console.log(`[live] ${error.message}; retrying`);return [];});
  code=findCode(mails,{to:mailbox.email,since:mailbox.sentAt,used:mailbox.used});
 }
 if(!code||!field)return 'waiting';
 await typeCode(page,code,field);
 if(fromFile)rmSync(otpFile!);else if(mailbox){mailbox.used.add(code);mailbox.entered=true;}
 const submit=await visibleIn(page,'button[type="submit"]:has-text("Submit")');
 // Crossmint may submit on the last digit and drop the button: a click that cannot land is fine.
 if(submit&&await submit.isEnabled({timeout:2_000}).catch(()=>false))await submit.click({timeout:5_000}).catch(()=>{});
 console.log('[live] entered the emailed code');return 'entered';
}

/** The sign-in code someone reading the mailbox (a person, or an agent) writes to PLOT_LIVE_OTP_FILE after `since`; the file is removed once read. */
export async function codeFromFile(role:LiveRole,since:number,ms:number):Promise<string>{
 if(!otpFile)throw new Error(`${role}: the accounts file has no inbox and PLOT_LIVE_OTP_FILE is not set, so nothing reads the emailed code`);
 console.log(`[live] ${role}: waiting for the emailed sign-in code in PLOT_LIVE_OTP_FILE`);
 const deadline=Date.now()+ms;
 while(Date.now()<deadline){
  if(existsSync(otpFile)&&statSync(otpFile).mtimeMs>=since-CLOCK_SKEW_MS){
   const value=readOtpFile();
   if(value){rmSync(otpFile);return value;}
  }
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 throw new Error(`${role}: no code in PLOT_LIVE_OTP_FILE after ${Math.round(ms/1000)} s`);
}

/** Whether a role can sign in on its own: the accounts file names its email. */
export const canSignIn=(role:LiveRole)=>emailOf(accounts,role)!==null;

const opened:{browser?:Browser,context?:BrowserContext}[]=[];
const pages:Page[]=[];

const APP_ENV:Record<LiveRole,string>={streamer:'PLOT_STREAMER_APP',viewer:'PLOT_VIEWER_APP',counter:'PLOT_COUNTER_APP'};

/** What shows only while the role is signed in. */
const signedIn=(page:Page,role:LiveRole)=>role==='streamer'?page.getByRole('region',{name:'Streamer console'}):page.getByRole('navigation',{name:'Sections'});

/** The role's page on `/app`, signed in: an expired session or an empty profile signs in again with the account email. */
export async function plotPage(role:LiveRole,cdp:string|undefined){
 let context:BrowserContext;
 // Chrome and Dia ask to approve each debugging connection; bring the app forward so the prompt is visible.
 const app=process.env[APP_ENV[role]];
 if(cdp&&app&&process.platform==='darwin')execFileSync('osascript',['-e',`tell application "${app.replace(/"/g,'')}" to activate`]);
 if(cdp){const browser=await chromium.connectOverCDP(await shimCdp(cdp),{timeout:5*60_000});opened.push({browser});context=browser.contexts()[0];if(!context)throw new Error(`${role}: the browser has no open window`);}
 else{context=await chromium.launchPersistentContext(profileDir(role),{headless:process.env.PLOT_LIVE_HEADED!=='1',channel:process.env.PLOT_LIVE_CHANNEL||undefined,viewport:{width:390,height:844}});opened.push({context});}
 const page=await context.newPage();pages.push(page);
 await page.setViewportSize({width:390,height:844});
 await page.goto(`${base}/app`);
 const email=emailOf(accounts,role);
 const inbox=accounts?.inbox;
 if(email&&inbox)mailboxes.set(page,{email,used:new Set(),sentAt:0,readAt:0,entered:false});
 const used=mailboxes.get(page)?.used??new Set<string>();
 // A code someone reads by hand takes longer than one read over IMAP.
 const signIn:SignIn={role,signedIn:signedIn(page,role),email:email??missingEmail(role),ms:inbox?300_000:900_000,wallet:role!=='streamer',
  code:since=>inbox?waitForCode(inbox,{to:email!,since,ms:180_000,used}):codeFromFile(role,since,600_000)};
 signIns.set(page,signIn);
 await ensureSignedIn(page,signIn);
 return page;
}

const signIns=new WeakMap<Page,SignIn>();
/** Before a bet: signs the page's role back in when its wallet session ended since `plotPage` opened it. */
export async function ensureSession(page:Page){
 const signIn=signIns.get(page);
 if(signIn)await ensureSignedIn(page,signIn);
}

/** For `beforeAll`: the streamer and viewer pages, with the streamer signed in. */
export async function openBrowsers():Promise<{streamer:Page;viewer:Page}>{
 const streamer=await plotPage('streamer',process.env.PLOT_STREAMER_CDP);
 const viewer=await plotPage('viewer',process.env.PLOT_VIEWER_CDP);
 await expect(streamer.getByRole('region',{name:'Streamer console'}),'the streamer browser must be signed in as a streamer').toBeVisible({timeout:60_000});
 return {streamer,viewer};
}

/** The counterparty: a second Plot viewer account, from PLOT_COUNTER_CDP or the `counter` profile. Closed by `closeBrowsers`. */
export async function openCounter():Promise<Page>{
 const counter=await plotPage('counter',process.env.PLOT_COUNTER_CDP);
 return counter;
}

/** For `afterAll`. For CDP this only disconnects: the user's own browsers stay open. */
export async function closeBrowsers(){
 for(const page of pages.splice(0))await page.close().catch(()=>{});
 for(const {browser,context} of opened.splice(0))await (browser??context)?.close().catch(()=>{});
 await closeShims();
}

export function timeline(page:Page){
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

export async function step<T>(name:string,fn:()=>Promise<T>):Promise<T>{
 const t0=Date.now();const value=await test.step(name,fn);
 test.info().annotations.push({type:'timing',description:`${name}: ${Date.now()-t0} ms`});
 return value;
}

/** The only owner of what a page has read from the app: the last market list and Byte USDC balance its own requests returned. */
export function watchApp(page:Page){
 let markets:LiveMarket[]=[],balance:bigint|undefined;
 page.on('response',async response=>{
  if(response.request().method()!=='GET'||!response.ok())return;
  const url=new URL(response.url());
  const isMarkets=url.pathname==='/api/plot/v1/markets',isAccount=url.pathname==='/api/plot/v1/account'&&url.searchParams.get('providerId')==='byte-usdc-devnet';
  if(!isMarkets&&!isAccount)return;
  const body:unknown=await response.json().catch(()=>undefined);
  if(typeof body!=='object'||body===null)return;
  if(isMarkets&&Array.isArray((body as {markets?:unknown}).markets))markets=parseMarkets(body);
  const value=(body as {balance?:unknown}).balance;
  if(isAccount&&typeof value==='string'&&/^\d+$/.test(value))balance=BigInt(value);
 });
 return {
  market:(title:string)=>markets.find(m=>m.title===title),
  usdcBalance:()=>balance,
  /** Reloads every 5 s until ok(read()) or ms run out; throws `timed out after {s} s waiting for {what}`. */
  async until<T>(read:()=>T|undefined,ok:(v:T)=>boolean,ms:number,what:string):Promise<T>{
   const deadline=Date.now()+ms;
   for(;;){
    const value=read();if(value!==undefined&&ok(value))return value;
    if(Date.now()>=deadline)throw new Error(`timed out after ${Math.round(ms/1000)} s waiting for ${what}`);
    await page.reload();await page.waitForTimeout(Math.min(5000,Math.max(0,deadline-Date.now())));
   }
  },
 };
}

/** Composer → `Create market`, waits (90 s) only for the market to be listed in what the streamer read; returns it.
 * The caller checks the provider first, then waits for what that provider needs (`awaitBetsOpen`, or Byte's `venue`). */
export async function createMarket(streamer:Page,app:ReturnType<typeof watchApp>,o:{title:string;window:string}):Promise<LiveMarket>{
 const panel=streamer.getByRole('region',{name:'Streamer console'});
 if(await panel.getByRole('button',{name:'Create market'}).isVisible())await panel.getByRole('button',{name:'Create market'}).click();
 await streamer.getByLabel('Question').fill(o.title);
 await streamer.getByRole('textbox',{name:'Option 1'}).fill('Sí');await streamer.getByRole('textbox',{name:'Option 2'}).fill('No');
 await streamer.getByLabel('Betting window (seconds)').fill(o.window);
 await streamer.locator('#plot-market-composer').getByRole('button',{name:'Create market'}).click();
 return app.until(()=>app.market(o.title),()=>true,90_000,`"${o.title}" in /api/plot/v1/markets`);
}

/** Waits for `Bets open` in the console (90 s) and for the market open in what the streamer read; returns it. */
export async function awaitBetsOpen(streamer:Page,app:ReturnType<typeof watchApp>,title:string):Promise<LiveMarket>{
 const managed=streamer.getByRole('region',{name:'Streamer console'}).locator('.phone-manager-chain-market',{hasText:title});
 await expect(managed.locator('.phone-status')).toHaveText('Bets open',{timeout:90_000});
 return app.until(()=>app.market(title),m=>m.chainStatus==='open',90_000,`"${title}" open in /api/plot/v1/markets`);
}

/** Waits up to 300 s for the card to show `label` on `option` (Sí by default), answering Crossmint's emailed code on a new device; a visible error fails.
 * `who` names the window in the log ("viewer" by default). */
export async function awaitBetPlaced(viewer:Page,card:Locator,label:string,o:{option?:string;who?:string}={}):Promise<void>{
 const failure=viewer.locator(BET_FAILURE),who=o.who??'viewer';
 const placed=card.getByRole('button',{name:new RegExp(`^${o.option??'Sí'}`)}).locator('.phone-outcome-stake',{hasText:label});
 // On a new device Crossmint first asks for an emailed code: the suite taps "Send code" and types it
 // from the role's mailbox, so the wait is longer and says so once.
 let asked=false;
 const deadline=Date.now()+300_000;let outcome=await betOutcome(failure,placed);
 while(outcome==='waiting'&&Date.now()<deadline){
  if(await viewer.getByText("Confirm it's you").count()){
   if(!asked){asked=true;console.log(`[live] new device: Crossmint asks the ${who} for an emailed code${mailboxes.has(viewer)?' (reading it from the mailbox)':otpFile?` (write it to ${otpFile})`:` (no email for this role in ${accountsPath()}: type it in the ${who} window)`}`);test.info().annotations.push({type:'new-device',description:'Crossmint asked for an emailed code'});}
   await answerCodePrompt(viewer);
  }
  await viewer.waitForTimeout(1000);outcome=await betOutcome(failure,placed);
 }
 assertPlaced(outcome,label,300);
}
