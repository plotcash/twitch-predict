import {test,expect,type Page} from '@playwright/test';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {Keypair,PublicKey} from '@solana/web3.js';
import {buildIdlPlotInstruction,type PlotIdl} from '../src/plot/instructions.js';

/** The client also reads the account of each provider lane (`?providerId=`); these markets are PLOT, so that lane holds nothing. */
const laneAccount=(url:string,wallet:string)=>new URL(url).searchParams.has('providerId')?{wallet,balance:'0',readStatus:'finalized',positions:[]}:null;
const NOT_PLACED='Your last bet was not placed and your balance was not charged. You can try again.';
const bundle=build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});

/**
 * A managed wallet betting 100 PLOT on Yes in a 300 / 200 market. Submit answers `submitted` (verified at confirmed) after
 * 400 ms and `/reconcile` is held, as if the bet never finalized, until `finish` answers it.
 */
async function harness(page:Page,size:{width:number;height:number}){
 await page.setViewportSize(size);
 await page.emulateMedia({reducedMotion:'reduce'});
 const code=(await bundle).outputFiles[0].text;
 const wallet=Keypair.generate().publicKey,program=new PublicKey('6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C'),mint=new PublicKey('BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'),identity='5'.repeat(64);
 const idl=JSON.parse(readFileSync('tests/fixtures/plot/idl-ae18a73.json','utf8')) as PlotIdl;idl.address=program.toBase58();
 const market=(yes:string)=>({id:'channel:rain',broadcasterId:'channel',predictionId:'rain',marketIdentity:identity,title:'Will it rain?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:yes},{id:'no',label:'No',optionIndex:1,stake:'200'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'});
 let pool='300',positions:unknown[]=[],status='submitted';
 let release!:()=>void;const finalized=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:code}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const u=new URL(route.request().url()),path=u.pathname.replace('/api/plot/v1/','').replace('intent-id/','');
  if(path==='markets/stream'){await route.abort();return;}
  if(path==='markets'){await route.fulfill({json:{markets:[market(pool)]}});return;}
  if(path==='packages'){await route.fulfill({json:{packages:[]}});return;}
  if(path==='account'){await route.fulfill({json:laneAccount(u.href,wallet.toBase58())??{wallet:wallet.toBase58(),balance:'3000',readStatus:'finalized',positions}});return;}
  if(path==='managed-intents/submit'){await new Promise(resolve=>setTimeout(resolve,400));await route.fulfill({json:{status:'submitted'}});return;}
  if(path==='managed-intents/reconcile'){await finalized;await route.fulfill({json:{status}}).catch(()=>{});return;}
  if(path==='managed-intents'&&route.request().method()==='POST'){
   const ix=buildIdlPlotInstruction(idl,program,{operation:'place_prediction',owner:wallet,payer:wallet,allowOwnerPayer:true,mint,marketIdentity:Buffer.from(identity,'hex'),existingPosition:false,option:0,amount:100n,sequence:0n});
   await route.fulfill({json:{id:'intent-id',status:'prepared',expiresAt:new Date(Date.now()+60000).toISOString(),instruction:{programId:program.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:ix.data.toString('base64')}}});return;
  }
  await route.fulfill({status:404,json:{}});
 });
 await page.goto(`/plot-test-harness?wallet=${wallet.toBase58()}`);
 const card=page.locator('.phone-market',{hasText:'Will it rain?'});
 await expect(card).toContainText('500 PLOT at stake');
 return {
  card,
  /** Answers the held reconcile. `confirmed` also makes the feed and the finalized account include the bet. */
  finish(final:'confirmed'|'failed'){
   status=final;
   if(final==='confirmed'){pool='400';positions=[{marketId:'channel:rain',optionId:'yes',optionIndex:0,sequence:'1',stake:'100',payout:null,claimed:false,chainStatus:'open'}];}
   release();
  },
  release:()=>release(),
 };
}
async function bet(page:Page,card:ReturnType<Page['locator']>){
 await card.getByRole('button',{name:/Yes/}).click();
 await page.getByLabel('PLOT to bet').fill('100');
 await page.getByRole('button',{name:'Confirm bet'}).click();
}
/** No horizontal scroll on the page or inside an open sheet, and every visible control is at least 44 px tall. */
async function fits(page:Page){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth&&[...document.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth))).toBe(true);
 const scope=page.locator('dialog[open]').or(page.locator('.phone-content')).first();
 for(const height of await scope.locator('button:visible,a.phone-connect:visible').evaluateAll(nodes=>nodes.map(node=>{
  // The touch area: a compact control (the bounty chip) extends it with an absolutely positioned ::before.
  const hit=getComputedStyle(node,'::before'),box=getComputedStyle(node),grow=hit.content!=='none'&&hit.position==='absolute'?-(parseFloat(hit.top)||0)-(parseFloat(hit.bottom)||0)-(parseFloat(box.borderTopWidth)||0)-(parseFloat(box.borderBottomWidth)||0):0;
  return node.getBoundingClientRect().height+Math.max(0,grow);
 })))expect(height).toBeGreaterThanOrEqual(44);
}

for(const size of [{width:360,height:800},{width:320,height:740}])
test(`reflects a confirmed managed bet within 2 s (${size.width} px)`,async({page})=>{
 const {card,finish,release}=await harness(page,size);
 try{
  await page.evaluate(()=>{
   const w=window as unknown as {plotReflectedAt?:number};
   const check=()=>{
    if(w.plotReflectedAt!==undefined)return;
    const shown=[...document.querySelectorAll('.phone-market')].find(el=>el.textContent?.includes('Will it rain?'))?.textContent??'';
    if(shown.includes('you bet 100 PLOT')&&shown.includes('Confirming')&&shown.includes('600 PLOT at stake'))w.plotReflectedAt=performance.now();
   };
   new MutationObserver(check).observe(document.body,{subtree:true,childList:true,characterData:true});
  });
  await bet(page,card);
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {plotReflectedAt?:number}).plotReflectedAt),{timeout:10_000}).toBeDefined();
  const ms=await page.evaluate(()=>{const w=window as unknown as {plotReflectedAt:number;plotTestSignedAt:number};return w.plotReflectedAt-w.plotTestSignedAt;});
  test.info().annotations.push({type:'reflection-ms',description:String(ms)});
  expect(ms).toBeLessThanOrEqual(2000);

  // CA-1 and CA-2: the pool and the shares include the bet; "Confirming" is its own line under the stake, inside Yes.
  const yes=card.locator('.phone-outcome[data-chosen="true"]');
  await expect(yes).toContainText('Yes');await expect(yes).toContainText('66%');
  await expect(card.locator('.phone-outcome',{hasText:'No'})).toContainText('33%');
  const stake=yes.locator('.phone-outcome-stake'),pending=yes.locator('.phone-outcome-pending');
  await expect(stake).toHaveText('you bet 100 PLOT');await expect(pending).toHaveText('Confirming');
  const [stakeBox,pendingBox]=[await stake.boundingBox(),await pending.boundingBox()];
  expect(pendingBox!.y).toBeGreaterThanOrEqual(stakeBox!.y+stakeBox!.height-1);
  expect(await stake.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  // "Confirming" is whole, on a single line, and inside the button.
  expect(await pending.evaluate(node=>{
   const box=node.getBoundingClientRect(),button=node.closest('.phone-outcome')!.getBoundingClientRect(),font=parseFloat(getComputedStyle(node).fontSize);
   return node.scrollWidth<=node.clientWidth&&box.height<font*2&&box.left>=button.left&&box.right<=button.right;
  })).toBe(true);
  // CA-3: nothing confirmed enables anything: no bets, the same busy line as before, and nothing to claim.
  for(const option of await card.locator('.phone-outcome').all())await expect(option).toBeDisabled();
  await expect(card.getByText('Confirming your bet: 100 PLOT on Yes…')).toBeVisible();
  await expect(page.getByText(/claim/i)).toHaveCount(0);
  await fits(page);
  await page.screenshot({path:`test-results/issue/bet-confirming-${size.width}.png`});

  await page.getByRole('button',{name:'My bets'}).click();
  const receipt=page.getByRole('group',{name:'Your bet on Will it rain?'});
  const row=(name:string)=>receipt.locator('div').filter({has:page.getByText(name,{exact:true})}).locator('dd');
  await expect(row('Your choice')).toHaveText('Yes');
  await expect(row('Bet')).toHaveText('100 PLOT');
  await expect(row('Status')).toHaveText('Confirming your bet');
  await expect(page.getByText(/claim/i)).toHaveCount(0);
  await fits(page);
  await page.screenshot({path:`test-results/issue/my-bets-confirming-${size.width}.png`});

  // Once it finalizes and the finalized account has it, "Confirming" goes and the amounts stay put.
  finish('confirmed');
  await expect(row('Status')).toHaveText('Open · awaiting close');
  await expect(row('Bet')).toHaveText('100 PLOT');
  await expect(receipt).not.toContainText('Confirming');
  await page.getByRole('button',{name:'Active'}).click();
  await expect(card.locator('.phone-outcome-pending')).toHaveCount(0);
  await expect(card).not.toContainText('Confirming');
  await expect(yes.locator('.phone-outcome-stake')).toHaveText('you bet 100 PLOT');
  await expect(card).toContainText('600 PLOT at stake');
 }finally{release();}
});

test('a confirmed bet that never lands goes back and says it was not charged',async({page})=>{
 const {card,finish,release}=await harness(page,{width:360,height:800});
 try{
  await bet(page,card);
  await expect(card.locator('.phone-outcome-pending')).toHaveText('Confirming');
  await expect(card).toContainText('600 PLOT at stake');
  finish('failed');
  await expect(page.getByRole('alert')).toContainText(NOT_PLACED);
  await expect(card).not.toContainText('you bet');
  await expect(card).not.toContainText('Confirming');
  await expect(card).toContainText('500 PLOT at stake');
  await expect(card.locator('.phone-outcome',{hasText:'Yes'})).toContainText('60%');
  await expect(card.locator('.phone-outcome',{hasText:'No'})).toContainText('40%');
  for(const option of await card.locator('.phone-outcome').all())await expect(option).toBeEnabled();
 }finally{release();}
});

test('reload keeps the confirming bet',async({page})=>{
 const {card,release}=await harness(page,{width:360,height:800});
 try{
  await bet(page,card);
  await expect(card.locator('.phone-outcome-pending')).toHaveText('Confirming');
  await page.reload();
  await expect(card.locator('.phone-outcome-stake')).toHaveText('you bet 100 PLOT');
  await expect(card.locator('.phone-outcome-pending')).toHaveText('Confirming');
  await expect(card).toContainText('600 PLOT at stake');
  await expect(card.getByText('Confirming your bet: 100 PLOT on Yes…')).toBeVisible();
 }finally{release();}
});
