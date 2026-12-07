import {test,expect,type Page} from '@playwright/test';
import {stakeLabel} from './bet-step.js';
import {providerSkip} from './markets.js';
import {awaitBetPlaced,awaitBetsOpen,closeBrowsers,createMarket,openBrowsers,step,timeline,watchApp} from './session.js';

// Full market lifecycle against a deployed Plot, with two real signed-in browsers:
// the streamer creates and closes; the viewer bets through the Crossmint wallet and is paid by the worker.
// With a single bettor only one side has bets, so the market must be canceled and refunded without fees.
const runs=Math.max(1,Number(process.env.PLOT_LIVE_RUNS??1));
// Each fee is 2% rounded down, so below 50 PLOT it would be 0 anyway and the refund would prove nothing.
const amount=process.env.PLOT_LIVE_AMOUNT??'50';
if(!/^\d+$/.test(amount)||Number(amount)<50)throw new Error('PLOT_LIVE_AMOUNT must be a whole number of at least 50');
const windowSeconds=process.env.PLOT_LIVE_WINDOW??'120';

let streamer:Page,viewer:Page,streamerApp:ReturnType<typeof watchApp>;
// One connection for every run: each new CDP connection needs another approval, and a failed run would restart the worker.
test.describe.configure({mode:'serial'});

test.beforeAll(async()=>{
 ({streamer,viewer}=await openBrowsers());
 streamerApp=watchApp(streamer);
});

test.afterAll(closeBrowsers);

for(let run=1;run<=runs;run++)test(`market lifecycle #${run}: create, bet ${amount} PLOT, close, void, refund`,async()=>{
 const title=`Live e2e ${new Date().toISOString().slice(0,19)} #${run}`;
 const panel=streamer.getByRole('region',{name:'Streamer console'});
 const managed=panel.locator('.phone-manager-chain-market',{hasText:title});

 // A market from another provider is skipped before waiting for `Bets open`, which an unlinked Byte market never shows.
 const market=await step('streamer creates the market',async()=>{
  const created=await createMarket(streamer,streamerApp,{title,window:windowSeconds});
  return providerSkip(created,'solana-devnet')?created:awaitBetsOpen(streamer,streamerApp,title);
 });
 const skip=providerSkip(market,'solana-devnet');test.skip(skip!==null,skip??'');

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
   await awaitBetPlaced(viewer,card,stakeLabel(amount));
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
