import {test,expect,type Locator,type Page} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {decimalAmount,formatAssetAmount} from '../../src/markets/amount.js';
import {BET_FAILURE} from './bet-step.js';
import {byteLiveConfig,counterSkip} from './byte-config.js';
import {placeCounterBet} from './counter-bet.js';
import {USDC,balanceError,bountyOf,msUntilClose,parseLimits,parseUsdc,providerSkip,stakeOf,topUpUnits,units,usdcStakeLabel,winReceiptError,type LiveMarket} from './markets.js';
import {answerCodePrompt,awaitBetPlaced,closeBrowsers,createMarket,openBrowsers,otpFile,step,watchApp} from './session.js';

// A Byte USDC market end to end against a deployed Plot with PLOT_MARKET_PROVIDER=byte-usdc-devnet:
// A resolves with a payout (the counterparty keypair bets on No) and B is voided with the bet and the bounty refunded.
const repoRoot=fileURLToPath(new URL('../../',import.meta.url));
const cfg=byteLiveConfig(process.env,repoRoot);
const amount=units(cfg.amount,USDC.decimals);
const usdc=(value:bigint)=>`${formatAssetAmount(value,USDC)} USDC`;

let streamer:Page,viewer:Page,streamerApp:ReturnType<typeof watchApp>,viewerApp:ReturnType<typeof watchApp>;
// A runs before B on the same connections; B starts once A's payout has arrived, so the balances do not mix.
test.describe.configure({mode:'serial'});

test.beforeAll(async()=>{
 ({streamer,viewer}=await openBrowsers());
 streamerApp=watchApp(streamer);viewerApp=watchApp(viewer);
});

test.afterAll(closeBrowsers);

const consoleMarket=(title:string)=>streamer.getByRole('region',{name:'Streamer console'}).locator('.phone-manager-chain-market',{hasText:title});
const viewerCard=(title:string)=>viewer.locator('.phone-market',{hasText:title});
const openMyBets=()=>viewer.getByRole('group',{name:'View bets'}).getByRole('button',{name:'My bets'}).click();
const optionOf=(m:LiveMarket,label:string)=>{const option=m.options.find(o=>o.label===label);if(!option)throw new Error(`the market has no "${label}" option`);return option;};

/** Creates the market, skips unless Byte made it, and waits for its pm_… link (venue, the only wait for it) and for it to open. */
async function createByteMarket(title:string):Promise<LiveMarket>{
 const created=await step('streamer creates the market',()=>createMarket(streamer,streamerApp,{title,window:cfg.window}));
 const skip=providerSkip(created,'byte-usdc-devnet');test.skip(skip!==null,skip??'');
 return step('the market is linked to Byte',async()=>{
  const linked=await streamerApp.until(()=>streamerApp.market(title),m=>m.venue!==null,90_000,'venue')
   .catch(()=>{throw new Error('the Byte market must be linked to a pm_… (venue is null)');});
  test.info().annotations.push({type:'byte-market',description:linked.venue!.account});
  return streamerApp.until(()=>streamerApp.market(title),m=>m.chainStatus==='open',90_000,`"${title}" open in /api/plot/v1/markets`);
 });
}

async function seeMarketOpen(title:string){
 await step('viewer sees the market open',async()=>{
  await expect(async()=>{await viewer.reload();await expect(viewerCard(title).getByRole('button',{name:/^Sí/})).toBeEnabled({timeout:15_000});}).toPass({timeout:90_000});
 });
}

/** Waits for `done` while answering Crossmint's emailed code on a new device; a visible error fails with its text. */
async function untilSigned(done:Locator,what:string,ms:number){
 const failure=viewer.locator(BET_FAILURE),deadline=Date.now()+ms;let asked=false;
 while(Date.now()<deadline){
  if(await failure.count())throw new Error(`${what} failed: ${(await failure.first().innerText()).trim()}`);
  if(await done.count())return;
  if(await viewer.getByText("Confirm it's you").count()){
   if(!asked){asked=true;console.log(`[live] new device: Crossmint asks for an emailed code${otpFile?` (write it to ${otpFile})`:' (type it in the viewer window)'}`);}
   await answerCodePrompt(viewer);
  }
  await viewer.waitForTimeout(1000);
 }
 throw new Error(`timed out after ${Math.round(ms/1000)} s waiting for ${what}`);
}

/** Waits (30 s) until `submit` is enabled; an alert in the sheet (limits, bounties closed, balance) fails with its text. */
async function readyToSubmit(sheet:Locator,submit:Locator,what:string){
 const alert=sheet.locator('[role="alert"]'),deadline=Date.now()+30_000;
 for(;;){
  if(await alert.count())throw new Error(`${what} failed: ${(await alert.first().innerText()).trim()}`);
  if(await submit.isEnabled())return;
  if(Date.now()>=deadline)throw new Error(`timed out after 30 s waiting for ${what} to be ready`);
  await viewer.waitForTimeout(500);
 }
}

/** The bounty on Sí: its new total, or null when bounties are off (CA-10). */
async function addBounty(market:LiveMarket,title:string):Promise<bigint|null>{
 return step('viewer adds a USDC bounty to Sí',async()=>{
  if(!market.incentives?.canAdd){test.info().annotations.push({type:'bounty',description:'skipped (PLOT_BYTE_INCENTIVES is off)'});return null;}
  const yes=optionOf(market,'Sí'),card=viewerCard(title),before=bountyOf(viewerApp.market(title)??market,yes.id);
  await card.getByRole('button',{name:'Add USDC bounty to Sí'}).click({timeout:60_000});
  const sheet=viewer.getByRole('dialog',{name:'Add bounty'}),limits=sheet.locator('.phone-incentive-limits');
  await expect(limits).toBeVisible({timeout:30_000});
  const {min,max}=parseLimits(await limits.innerText()),added=cfg.bounty?units(cfg.bounty,USDC.decimals):min;
  if(added<min||added>max)throw new Error(`PLOT_LIVE_BYTE_BOUNTY ${usdc(added)} is outside the bounty limits (Min ${usdc(min)} · Max ${usdc(max)})`);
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

/** Bets cfg.amount on Sí from the managed wallet, topping up by card when the sheet asks for it (CA-11, CA-12).
 * Returns the USDC units the top-up delivered (0n without one), so a balance noted before can include them. */
async function betOnYes(market:LiveMarket,title:string):Promise<bigint>{
 const card=viewerCard(title);
 const toppedUp=await step(`viewer bets ${cfg.amount} USDC on Sí`,async()=>{
  await card.getByRole('button',{name:/^Sí/}).click();
  const sheet=viewer.getByRole('dialog',{name:'Confirm bet'}),submit=sheet.locator('button[type="submit"]');
  await sheet.getByLabel('USDC to bet').fill(cfg.amount);
  await readyToSubmit(sheet,submit,'the bet');
  const delivered=await step('viewer tops up USDC if needed',async()=>{
   if(!/^Add .+ USDC by card$/.test((await submit.innerText()).trim()))return 0n;
   await submit.click({timeout:10_000});
   console.log('[live] the viewer needs USDC: finish the Crossmint card checkout in the viewer window');
   test.info().annotations.push({type:'top-up',description:'Crossmint card checkout'});
   const topUp=viewer.getByRole('dialog',{name:'Pay by card'});
   const units=topUpUnits(await topUp.getByText(/^You need .+ more USDC/).innerText({timeout:30_000}));
   await expect(topUp.getByText('Your USDC arrived.')).toBeVisible({timeout:Math.max(1,msUntilClose(market,Date.now(),0))})
    .catch(()=>{throw new Error('the USDC top-up did not arrive before the market closed');});
   await topUp.getByRole('button',{name:/^Confirm bet/}).click({timeout:10_000});
   return units;
  });
  if(delivered===0n)await submit.click({timeout:10_000});
  await awaitBetPlaced(viewer,card,usdcStakeLabel(cfg.amount));
  return delivered;
 });
 await step('the bet appears in My bets',async()=>{
  await openMyBets();
  const receipt=viewer.getByRole('group',{name:`Your bet on ${title}`});
  await expect(receipt).toBeVisible({timeout:60_000});
  await expect(receipt.getByText(usdc(amount),{exact:true})).toBeVisible();
 });
 return toppedUp;
}

/** My bets after a reload, until `text` shows on the market's resolution card. */
async function untilResolution(title:string,text:string,ms:number){
 const own=viewer.getByRole('article',{name:`Resolution of ${title}`});
 await expect(async()=>{await viewer.reload();await openMyBets();await expect(own.getByText(text)).toBeVisible({timeout:15_000});}).toPass({timeout:ms});
 return {own,row:(label:string)=>own.locator('dt',{hasText:label}).locator('xpath=following-sibling::dd[1]')};
}

test(`byte market resolves and pays: create, bounty, bet ${cfg.amount} USDC, resolve, payout`,async()=>{
 test.setTimeout(25*60_000);
 const skip=counterSkip(cfg);test.skip(skip!==null,skip??'');
 const counter=cfg.counter!;
 const title=`Live byte ${new Date().toISOString().slice(0,19)} resolve`;
 const market=await createByteMarket(title);
 await seeMarketOpen(title);
 const bounty=await addBounty(market,title);
 await betOnYes(market,title);

 await step(`the counterparty bets ${cfg.counterAmount} USDC on No`,async()=>{
  const option=optionOf(market,'No').optionIndex;
  if(option===null)throw new Error('the No option has no optionIndex in /api/plot/v1/markets');
  const {signature,bettor}=await placeCounterBet({...counter,market:market.venue!.account,option,amount:units(cfg.counterAmount,USDC.decimals)});
  test.info().annotations.push({type:'counter-bet',description:`${bettor} ${signature}`});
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
});

test(`byte market voids and refunds: create, bounty, bet ${cfg.amount} USDC, void, refund`,async()=>{
 test.setTimeout(25*60_000);
 const title=`Live byte ${new Date().toISOString().slice(0,19)} void`;
 const market=await createByteMarket(title);
 await seeMarketOpen(title);
 const before=await step('viewer notes the USDC balance',async()=>{
  if(viewerApp.usdcBalance()===undefined)await openMyBets();
  const balance=await viewerApp.until(()=>viewerApp.usdcBalance(),()=>true,90_000,'the viewer USDC balance in /api/plot/v1/account');
  await viewer.getByRole('group',{name:'View bets'}).getByRole('button',{name:'Active'}).click();
  return balance;
 });
 const bounty=await addBounty(market,title);
 // A card top-up during the bet stays in the wallet after the refund.
 const expected=before+await betOnYes(market,title);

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
