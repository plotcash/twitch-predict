import {test,expect,type Locator,type Page} from '@playwright/test';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {decimalAmount,formatAssetAmount} from '../../src/markets/amount.js';
import {BET_FAILURE} from './bet-step.js';
import {byteLiveConfig,counterSkip,usdcNeeds} from './byte-config.js';
import {emailOf} from './accounts.js';
import {payByTestCard,usdcPackage} from './card-checkout.js';
import {textIn,visibleIn} from './frames.js';
import {USDC,balanceError,bountyOf,msUntilClose,parseLimits,parseUsdc,providerSkip,stakeOf,topUpUnits,units,usdcStakeLabel,winReceiptError,type LiveMarket} from './markets.js';
import {profileDir} from './profiles.js';
import {accounts,answerCodePrompt,awaitBetPlaced,base,canSignIn,closeBrowsers,createMarket,ensureSession,openBrowsers,openCounter,step,watchApp} from './session.js';

// A Byte USDC market end to end against a deployed Plot with PLOT_MARKET_PROVIDER=byte-usdc-devnet:
// A resolves with a payout (a second Plot account bets on No from its managed wallet) and B is voided with the bet and the bounty refunded.
// Every bet, bounty and top-up goes through the app, as a user would: no wallet outside Plot signs anything.
// Nobody has to touch anything: each role signs in with its email, and a bettor short of USDC buys it by card with the staging test card.
const cfg=byteLiveConfig(process.env,{counterProfile:!process.env.PLOT_COUNTER_CDP&&(existsSync(profileDir('counter'))||canSignIn('counter'))});
const needs=usdcNeeds(cfg);
const amount=units(cfg.amount,USDC.decimals);
const usdc=(value:bigint)=>`${formatAssetAmount(value,USDC)} USDC`;

let streamer:Page,viewer:Page,counterPage:Page|undefined,streamerApp:ReturnType<typeof watchApp>,viewerApp:ReturnType<typeof watchApp>;
/** A signed-in Plot viewer account, its role in the accounts file and the name of its window in the logs. */
type Bettor={page:Page;role:'viewer'|'counter';who:'viewer'|'counterparty'};
const asViewer=():Bettor=>({page:viewer,role:'viewer',who:'viewer'});
// A runs before B on the same connections; B starts once A's payout has arrived, so the balances do not mix.
test.describe.configure({mode:'serial'});

test.beforeAll(async()=>{
 ({streamer,viewer}=await openBrowsers());
 streamerApp=watchApp(streamer);viewerApp=watchApp(viewer);
});

// PLOT_LIVE_EVIDENCE: a folder (like .humanlayer/tasks/<task>/) that gets each window's screenshot after every test. A window
// still on a sign-in or emailed-code screen is skipped, so an email never lands in a screenshot.
test.afterEach(async()=>{
 const dir=process.env.PLOT_LIVE_EVIDENCE,info=test.info();if(!dir)return;
 mkdirSync(dir,{recursive:true});
 const name=info.title.split(':')[0]!.replace(/\W+/g,'-');
 for(const [who,page] of [['streamer',streamer],['viewer',viewer],['counterparty',counterPage]] as const){
  if(!page||page.isClosed()||await visibleIn(page,'#emailInput, input[type="email"], input[autocomplete="email"]')||await textIn(page,/Check your email|Confirm it's you|sent to/i))continue;
  await page.screenshot({path:join(dir,`${name}-${info.status}-${who}.png`)}).catch(()=>{});
 }
});

test.afterAll(closeBrowsers);

const consoleMarket=(title:string)=>streamer.getByRole('region',{name:'Streamer console'}).locator('.phone-manager-chain-market',{hasText:title});
const cardOf=(page:Page,title:string)=>page.locator('.phone-market',{hasText:title});
const viewerCard=(title:string)=>cardOf(viewer,title);
const myBets=(page:Page)=>page.getByRole('group',{name:'View bets'}).getByRole('button',{name:'My bets'}).click();
const openMyBets=()=>myBets(viewer);
const optionOf=(m:LiveMarket,label:string)=>{const option=m.options.find(o=>o.label===label);if(!option)throw new Error(`the market has no "${label}" option`);return option;};

/** Creates the market, skips unless Byte made it, and waits for its pm_… link (venue, the only wait for it) and for it to open. */
/** Byte sometimes never links a new market. That is Byte's failure, not the suite's: annotate it and create one more market, once. */
async function createByteMarket(kind:'resolve'|'void'):Promise<{market:LiveMarket;title:string}>{
 for(let attempt=1;;attempt++){
  const title=`Live byte ${new Date().toISOString().slice(0,19)} ${kind}`;
  const created=await step('streamer creates the market',()=>createMarket(streamer,streamerApp,{title,window:cfg.window}));
  const skip=providerSkip(created,'byte-usdc-devnet');test.skip(skip!==null,skip??'');
  const linked=await step('the market is linked to Byte',()=>streamerApp.until(()=>streamerApp.market(title),m=>m.venue!==null,90_000,'venue').catch(()=>null));
  if(!linked){
   test.info().annotations.push({type:'byte-link-failure',description:`"${title}" had no pm_… after 90 s (Byte did not link it)`});
   if(attempt>=2)throw new Error('the Byte market must be linked to a pm_… (venue is null), twice in a row');
   console.log('[live] Byte did not link the market in 90 s: creating another one');
   continue;
  }
  test.info().annotations.push({type:'byte-market',description:linked.venue!.account});
  const market=await step('the market opens',()=>streamerApp.until(()=>streamerApp.market(title),m=>m.chainStatus==='open',90_000,`"${title}" open in /api/plot/v1/markets`));
  return {market,title};
 }
}

/** In Balance, buys what the bettor lacks for `need` ("Buy N USDC by card", the in-app purchase) and pays the staging checkout with the test card. */
async function ensureUsdc({page,role,who}:Bettor,need:bigint){
 await step(`${who} has ${usdc(need)}`,async()=>{
  for(let purchases=0;;purchases++){
   await page.goto(`${base}/app#balance`);
   const panel=page.getByRole('region',{name:'Your USDC'});
   await expect(panel.or(page.getByRole('region',{name:'Your points'}))).toBeVisible({timeout:60_000});
   // A PLOT deployment sells points here: the spec skips once it sees the market's provider.
   if(!await panel.isVisible())break;
   const units=await page.evaluate(async()=>{
    const response=await fetch('/api/managed-wallet/usdc-balance',{headers:{accept:'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`}});
    const body=await response.json().catch(()=>null) as {units?:unknown}|null;
    return response.ok&&typeof body?.units==='string'?body.units:null;
   });
   if(units===null)throw new Error(`could not read the ${who} USDC balance`);
   const packages=await panel.locator('input[name="usdc-amount"]').evaluateAll(inputs=>inputs.map(i=>Number((i as HTMLInputElement).value)));
   const pick=usdcPackage(BigInt(units),need,packages);
   if(pick===null)break;
   if(purchases>=3)throw new Error(`the ${who} still has ${usdc(BigInt(units))} after 3 card purchases, needs ${usdc(need)}`);
   test.info().annotations.push({type:'top-up',description:`${who}: bought ${pick} USDC by card in Balance`});
   console.log(`[live] the ${who} has ${usdc(BigInt(units))} and needs ${usdc(need)}: buying ${pick} USDC by card`);
   await panel.getByRole('radio',{name:`${pick} USDC`}).check();
   await panel.getByRole('button',{name:`Buy ${pick} USDC by card`}).click();
   const sheet=page.getByRole('dialog',{name:'Pay by card'}),alert=panel.getByRole('alert');
   await expect(sheet.or(alert).first()).toBeVisible({timeout:30_000});
   if(await alert.isVisible())throw new Error(`the ${who} USDC purchase failed: ${(await alert.innerText()).trim()}`);
   await payByTestCard(page,{done:panel.getByText(/^Your .+ USDC arrived\.$/),email:emailOf(accounts,role)??'',ms:10*60_000,screenshot:test.info().outputPath(`checkout-${who}.png`),who});
  }
  await page.goto(`${base}/app`);
 });
}

async function seeMarketOpen(title:string,{page,who}:Bettor=asViewer()){
 await step(`${who} sees the market open`,async()=>{
  await expect(async()=>{await page.reload();await expect(cardOf(page,title).getByRole('button',{name:/^Sí/})).toBeEnabled({timeout:15_000});}).toPass({timeout:90_000});
 });
 // The wallet session can end while Plot's stays: sign back in before the bet, not when it fails to sign.
 await step(`${who} wallet session is valid`,()=>ensureSession(page));
}

/** Waits for `done` while answering Crossmint's emailed code on a new device; a visible error fails with its text. */
async function untilSigned(done:Locator,what:string,ms:number,{page,who}:Bettor=asViewer()){
 const failure=page.locator(BET_FAILURE),deadline=Date.now()+ms;let asked=false;
 while(Date.now()<deadline){
  if(await failure.count())throw new Error(`${what} failed: ${(await failure.first().innerText()).trim()}`);
  if(await done.count())return;
  if(await page.getByText("Confirm it's you").count()){
   if(!asked){asked=true;console.log(`[live] new device: Crossmint asks the ${who} for an emailed code`);test.info().annotations.push({type:'new-device',description:`${who}: Crossmint asked for an emailed code`});}
   await answerCodePrompt(page);
  }
  await page.waitForTimeout(1000);
 }
 throw new Error(`timed out after ${Math.round(ms/1000)} s waiting for ${what}`);
}

/** Waits (30 s) until `submit` is enabled; an alert in the sheet (limits, bounties closed, balance) fails with its text. */
async function readyToSubmit(sheet:Locator,submit:Locator,what:string,page:Page=viewer){
 const alert=sheet.locator('[role="alert"]'),deadline=Date.now()+30_000;
 for(;;){
  if(await alert.count())throw new Error(`${what} failed: ${(await alert.first().innerText()).trim()}`);
  if(await submit.isEnabled())return;
  if(Date.now()>=deadline)throw new Error(`timed out after 30 s waiting for ${what} to be ready`);
  await page.waitForTimeout(500);
 }
}

/** The bounty on Sí: its new total, or null when bounties are off (CA-10). */
async function addBounty(market:LiveMarket,title:string):Promise<bigint|null>{
 return step('viewer adds a USDC bounty to Sí',async()=>{
  if(!market.incentives?.canAdd){test.info().annotations.push({type:'bounty',description:'skipped: the market takes no bounties (PLOT_BYTE_INCENTIVES off, or an operator market)'});return null;}
  const yes=optionOf(market,'Sí'),card=viewerCard(title),before=bountyOf(viewerApp.market(title)??market,yes.id);
  const sheet=viewer.getByRole('dialog',{name:'Add bounty'}),limits=sheet.locator('.phone-incentive-limits');
  // Byte caps a side's bounties at volume ÷ options and counts a new bet seconds after it lands (Max 0 until then): reopen the sheet for a new quote.
  const quote=async()=>{
   await card.getByRole('button',{name:'Add USDC bounty to Sí'}).click({timeout:60_000});
   await expect(limits).toBeVisible({timeout:30_000});
   const {min,max}=parseLimits(await limits.innerText());
   return {min,max,added:cfg.bounty?units(cfg.bounty,USDC.decimals):min};
  };
  let limit=await quote();
  for(const deadline=Date.now()+120_000;limit.added<limit.min||limit.added>limit.max;limit=await quote()){
   if(limit.max===0n&&Date.now()>=deadline)throw new Error(`Byte still quotes Max 0 USDC for a Sí bounty after 120 s: it has not counted the bets on this market (no volume), so it takes no bounty`);
   if(limit.added<limit.min||Date.now()>=deadline)throw new Error(cfg.bounty?`PLOT_LIVE_BYTE_BOUNTY ${usdc(limit.added)} is outside the bounty limits (Min ${usdc(limit.min)} · Max ${usdc(limit.max)})`:`Byte's bounty limits leave no room for the minimum (Min ${usdc(limit.min)} · Max ${usdc(limit.max)})`);
   await sheet.getByRole('button',{name:'Close'}).click({timeout:10_000});
   await viewer.waitForTimeout(5000);
  }
  const added=limit.added;
  await sheet.getByLabel('USDC to add').fill(decimalAmount(added,USDC.decimals));
  const submit=sheet.locator('button[type="submit"]');
  await readyToSubmit(sheet,submit,'the bounty');
  await expect(submit).toHaveText(/^Add [\d,.]+ USDC$/);
  await submit.click({timeout:10_000});
  const note=card.locator('.phone-bounty-note',{hasText:/^(Bounty added:|Byte did not record)/});
  await untilSigned(note,'the bounty',300_000);
  const text=(await note.first().innerText()).trim();
  if(!text.startsWith('Bounty added:'))throw new Error(text);
  const total=bountyOf(await viewerApp.until(()=>viewerApp.market(title),m=>bountyOf(m,yes.id)>before,120_000,'the Sí bounty total to grow in /api/plot/v1/markets'),yes.id);
  expect(total,'the Sí bounty total is the previous one plus the bounty').toBe(before+added);
  await expect(card.locator('.phone-incentive-row',{hasText:'Sí bounty'})).toContainText(formatAssetAmount(total,USDC),{timeout:30_000});
  return total;
 });
}

/** Bets `amount` USDC on `option` from the bettor's managed wallet, topping up by card when the sheet asks for it.
 * Returns the USDC units the top-up delivered (0n without one), so a balance noted before can include them. */
async function betOn(market:LiveMarket,title:string,o:{option:'Sí'|'No';amount:string;bettor?:Bettor}):Promise<bigint>{
 const bettor=o.bettor??asViewer(),{page,who}=bettor,card=cardOf(page,title);
 const toppedUp=await step(`${who} bets ${o.amount} USDC on ${o.option}`,async()=>{
  await card.getByRole('button',{name:new RegExp(`^${o.option}`)}).click();
  const sheet=page.getByRole('dialog',{name:'Confirm bet'}),submit=sheet.locator('button[type="submit"]');
  await sheet.getByLabel('USDC to bet').fill(o.amount);
  await readyToSubmit(sheet,submit,`the ${who} bet`,page);
  const delivered=await step(`${who} tops up USDC if needed`,async()=>{
   if(!/^Add .+ USDC by card$/.test((await submit.innerText()).trim()))return 0n;
   await submit.click({timeout:10_000});
   console.log(`[live] the ${who} needs USDC for the bet: paying the card top-up with the staging test card`);
   test.info().annotations.push({type:'top-up',description:`${who}: Crossmint card checkout in the bet sheet`});
   const topUp=page.getByRole('dialog',{name:'Pay by card'});
   const units=topUpUnits(await topUp.getByText(/^You need .+ more USDC/).innerText({timeout:30_000}));
   await payByTestCard(page,{done:topUp.getByText('Your USDC arrived.'),email:emailOf(accounts,bettor.role)??'',ms:Math.max(1,msUntilClose(market,Date.now(),0)),screenshot:test.info().outputPath(`top-up-${who}.png`),who})
    .catch((error:Error)=>{throw new Error(`the ${who} USDC top-up did not arrive before the market closed: ${error.message}`);});
   await topUp.getByRole('button',{name:/^Confirm bet/}).click({timeout:10_000});
   return units;
  });
  if(delivered===0n)await submit.click({timeout:10_000});
  await awaitBetPlaced(page,card,usdcStakeLabel(o.amount),{option:o.option,who});
  return delivered;
 });
 await step(`the ${who} bet appears in My bets`,async()=>{
  await myBets(page);
  const receipt=page.getByRole('group',{name:`Your bet on ${title}`});
  await expect(receipt).toBeVisible({timeout:60_000});
  await expect(receipt.getByText(usdc(units(o.amount,USDC.decimals)),{exact:true})).toBeVisible();
  // Back to the feed, so the next bet on this page finds the card.
  await page.getByRole('group',{name:'View bets'}).getByRole('button',{name:'Active'}).click();
 });
 return toppedUp;
}

/** My bets after a reload, until `text` shows on the market's resolution card. */
async function untilResolution(title:string,text:string,ms:number,page:Page=viewer){
 const own=page.getByRole('article',{name:`Resolution of ${title}`});
 await expect(async()=>{await page.reload();await myBets(page);await expect(own.getByText(text)).toBeVisible({timeout:15_000});}).toPass({timeout:ms});
 return {own,row:(label:string)=>own.locator('dt',{hasText:label}).locator('xpath=following-sibling::dd[1]')};
}

test(`byte market resolves and pays: create, bounty, bet ${cfg.amount} USDC, resolve, payout`,async()=>{
 test.setTimeout(25*60_000);
 const skip=counterSkip(cfg);test.skip(skip!==null,skip??'');
 // Opened before the market, so a CDP approval prompt does not eat into the betting window.
 const counter:Bettor={page:await step('the counterparty browser opens',openCounter),role:'counter',who:'counterparty'};
 counterPage=counter.page;
 await ensureUsdc(asViewer(),needs.viewer);
 await ensureUsdc(counter,needs.counter);
 const {market,title}=await createByteMarket('resolve');
 await seeMarketOpen(title);
 // Byte caps a side's bounties at volume ÷ options, so the bet goes first.
 await betOn(market,title,{option:'Sí',amount:cfg.amount});
 const bounty=await addBounty(market,title);
 await seeMarketOpen(title,counter);
 // The same account cannot bet on both options: the sheet shows "You already picked another option in this market."
 await betOn(market,title,{option:'No',amount:cfg.counterAmount,bettor:counter});

 await step('Byte counts the bet on No',async()=>{
  // A locked market with bets on one side only is canceled: Byte must count No before the window ends.
  await streamerApp.until(()=>streamerApp.market(title),m=>stakeOf(m,'No')>0n,msUntilClose(market,Date.now(),30_000),'the stake on No')
   .catch(()=>{throw new Error('Byte has not counted the bet on No: the market would be canceled as one-sided');});
 });

 await step('streamer closes and confirms Sí',async()=>{
  const managed=consoleMarket(title);
  await managed.getByRole('button',{name:'Close bets'}).click();
  // Byte keeps taking bets until its own window ends; only then the streamer can pick the winner.
  await expect(managed.locator('.phone-status')).toHaveText('Bets closed',{timeout:msUntilClose(market,Date.now(),0)+180_000});
  await managed.getByRole('radio',{name:/^Sí/}).check();
  await managed.getByRole('button',{name:'Confirm winner'}).click();
  await expect(managed.locator('.phone-status')).toHaveText(/Settling|Resolved/,{timeout:60_000});
  await expect(managed.getByText('Winner: Sí')).toBeVisible({timeout:300_000});
 });

 await step('the viewer is paid: My bets shows the win in USDC',async()=>{
  // Byte pays seconds after the result; the worker's fallback takes 10 min.
  const {own,row}=await untilResolution(title,'Paid to your wallet',12*60_000);
  const result=own.locator('[aria-label="Market result"]');
  await expect(result.locator('.resolution-outcome.winner')).toContainText('Sí');
  await expect(result.locator('.resolution-outcome.winner')).toContainText('Won');
  await expect(result.locator('.resolution-outcome.loser')).toContainText('No');
  await expect(result.locator('.resolution-outcome.loser')).toContainText('Lost');
  await expect(own.getByRole('region',{name:'Your result'})).toContainText('Your net profit');
  const receipt={stake:parseUsdc(await row('Your bet').innerText()),payout:parseUsdc(await row('Total payout (includes stake)').innerText()),net:parseUsdc(await row('Net').innerText())};
  const error=winReceiptError(receipt,amount);if(error)throw new Error(error);
  if(bounty!==null)await expect(own.getByRole('region',{name:'Bounty result'})).toContainText(`${usdc(bounty)} paid out by Byte`);
 });

 await step('the counterparty sees its loss in My bets',async()=>{
  const {own,row}=await untilResolution(title,'Your net loss',5*60_000,counter.page);
  await expect(own.locator('[aria-label="Market result"] .resolution-outcome.loser')).toContainText('No');
  await expect(row('Your bet')).toHaveText(usdc(units(cfg.counterAmount,USDC.decimals)));
  await expect(row('Total payout (includes stake)')).toHaveText('0 USDC');
 });
});

test(`byte market voids and refunds: create, bounty, bet ${cfg.amount} USDC, void, refund`,async()=>{
 test.setTimeout(25*60_000);
 await ensureUsdc(asViewer(),needs.viewer);
 const {market,title}=await createByteMarket('void');
 await seeMarketOpen(title);
 const before=await step('viewer notes the USDC balance',async()=>{
  if(viewerApp.usdcBalance()===undefined)await openMyBets();
  const balance=await viewerApp.until(()=>viewerApp.usdcBalance(),()=>true,90_000,'the viewer USDC balance in /api/plot/v1/account');
  await viewer.getByRole('group',{name:'View bets'}).getByRole('button',{name:'Active'}).click();
  return balance;
 });
 // A card top-up during the bet stays in the wallet after the refund. Byte caps bounties at volume ÷ options: bet first.
 const expected=before+await betOn(market,title,{option:'Sí',amount:cfg.amount});
 const bounty=await addBounty(market,title);

 await step('streamer closes bets and the one-sided market is canceled',async()=>{
  const managed=consoleMarket(title);
  await managed.getByRole('button',{name:'Close bets'}).click();
  await expect(managed.locator('.phone-status')).toHaveText('Canceled',{timeout:msUntilClose(market,Date.now(),0)+180_000});
  await expect(managed.getByText('Canceled · every bet was refunded')).toBeVisible();
 });

 await step('the bet and the bounty are refunded',async()=>{
  const {own,row}=await untilResolution(title,'Refunded to your wallet',10*60_000);
  await expect(own.locator('[aria-label="Market result"] .resolution-outcome',{hasText:'Voided'})).toHaveCount(market.options.length);
  await expect(own.getByRole('region',{name:'Your result'})).toContainText('Bet refunded · No gain or loss');
  await expect(row('Total payout (refund)')).toHaveText(usdc(amount));
  await expect(row('Net')).toHaveText('0 USDC');
  if(bounty!==null)await expect(own.getByRole('region',{name:'Bounty result'})).toContainText(`${usdc(bounty)} refunded to backers · market voided`);
 });

 await step("the viewer's USDC balance returns",async()=>{
  await viewerApp.until(()=>viewerApp.usdcBalance(),b=>b===expected,10*60_000,'the USDC balance')
   .catch(()=>{throw new Error(balanceError(expected,viewerApp.usdcBalance()??expected)??'USDC balance did not return');});
 });
});
