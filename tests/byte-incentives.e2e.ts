import {test,expect,type Page} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';
import {BYTE_USDC_MINT} from '../src/markets/byte/program.js';
import {buildByteIncentiveTransfer} from '../src/markets/byte/incentive.js';

const USDC=1_000_000n;
const sizes=[{width:360,height:800},{width:320,height:740}];
const usdcAsset={id:BYTE_USDC_MINT,symbol:'USDC',decimals:6};
let bundle:Promise<string>|undefined;
const harness=()=>bundle??=build({entryPoints:['tests/fixtures/byte-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}}).then(result=>result.outputFiles[0].text);

type Position={marketId:string;optionId:string;optionIndex:number;sequence:string;stake:string;payout:string|null;claimed:boolean;chainStatus:'open'|'locked'|'resolved'|'canceled'};
type Incentives={canAdd:boolean;backedOutcomeId:string|null;options:{outcomeId:string;amount:string;backers:number|null}[]};
type Market=Record<string,unknown>&{id:string;chainStatus:string;twitchStatus:string;incentives?:Incentives|null};
type Quote={outcomeId:string;open:boolean;minUnits:string;maxUnits:string;deadline:string};
type State={
 wallet:string;
 markets:Market[];
 /** USDC of the session wallet, in base units. */
 usdc:bigint;
 bytePositions:Position[];
 /** The window Byte quotes, or 503 when Byte is down. */
 quote:Quote|503;
 /** Status the prepare route answers instead of the transfer (closed market 409, Byte down 503). */
 prepareStatus:number|null;
 /** The server's `code` with that status. */
 prepareCode?:string;
 /** The server returns a transfer of one more base unit than asked. */
 tamper:boolean;
 /** How Byte's registration went, as the intent reports it. */
 registration:'registered'|'pending'|'rejected';
 prepares:number;
};

const venueAccount=Keypair.generate().publicKey.toBase58();
const backed=(amount='3000000',backers:number|null=2):Incentives=>({canAdd:true,backedOutcomeId:'yes',options:[{outcomeId:'yes',amount,backers},{outcomeId:'no',amount:'0',backers:0}]});
function byteMarket(id:string,fields:Record<string,unknown>={}):Market{
 return {id:`byte:${id}`,broadcasterId:'byte',broadcasterLogin:'bytecaster',broadcasterName:'Bytecaster',predictionId:id,marketIdentity:Buffer.from(id.padEnd(32,'0')).toString('hex').slice(0,64),title:`USDC market ${id}?`,options:[{id:'yes',label:'Yes',optionIndex:0,stake:'4000000'},{id:'no',label:'No',optionIndex:1,stake:'6000000'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:0,streamerBps:0,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T20:30:00Z',timeoutAt:'2100-01-02T00:00:00Z',providerId:'byte-usdc-devnet',asset:usdcAsset,venue:{by:'Byte',account:venueAccount,minBet:'100000',maxBet:'25000000',maxPool:'500000000'},incentives:backed(),...fields};
}
const plotMarket=(fields:Record<string,unknown>={}):Market=>({id:'plot:round',broadcasterId:'plot',broadcasterLogin:'plotcaster',broadcasterName:'Plotcaster',predictionId:'round',marketIdentity:'c'.repeat(64),title:'PLOT market?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'100'},{id:'no',label:'No',optionIndex:1,stake:'100'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z',providerId:'solana-devnet',asset:{id:'PLOT',symbol:'PLOT',decimals:0},incentives:null,...fields});
const window_=():Quote=>({outcomeId:'yes',open:true,minUnits:'1000000',maxUnits:'20000000',deadline:'2100-01-01T20:00:00Z'});

function newState(fields:Partial<State>={}):State{
 return {wallet:Keypair.generate().publicKey.toBase58(),markets:[byteMarket('open'),plotMarket()],usdc:10n*USDC,bytePositions:[],quote:window_(),prepareStatus:null,tamper:false,registration:'registered',prepares:0,...fields};
}

/** Serves the API from `state`, as the server would, without network or Byte. */
async function open(page:Page,state:State,size:{width:number;height:number}){
 const script=await harness();
 await page.route('**/byte-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/byte-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><link rel="stylesheet" href="/funding.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/byte-test-harness.js"></script>'}));
 const prepared=new Map<string,bigint>();
 await page.route('**/api/managed-wallet/**',route=>route.fulfill(new URL(route.request().url()).pathname.endsWith('/usdc-balance')?{json:{units:state.usdc.toString()}}:{json:{blockhash:'11111111111111111111111111111111'}}));
 await page.route('**/api/plot/v1/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
  if(path.endsWith('/markets'))return route.fulfill({json:{markets:state.markets}});
  if(path.endsWith('/account'))return route.fulfill({json:url.searchParams.get('providerId')==='byte-usdc-devnet'
   ?{wallet:state.wallet,balance:state.usdc.toString(),readStatus:'finalized',positions:state.bytePositions}
   :{wallet:state.wallet,balance:'1000',readStatus:'finalized',positions:[]}});
  if(path.endsWith('/incentive-quote'))return state.quote===503?route.fulfill({status:503,json:{error:'Byte is unavailable. Nothing was charged.',code:'byte_unavailable'}}):route.fulfill({json:state.quote});
  if(path.endsWith('/providers/byte-usdc-devnet/incentive-intents')&&method==='POST'){
   state.prepares++;
   if(state.prepareStatus)return route.fulfill({status:state.prepareStatus,json:{error:'refused',...state.prepareCode?{code:state.prepareCode}:{}}});
   const body=route.request().postDataJSON() as {parameters:{amount:string}};
   const id=`bounty-${state.prepares}`,units=BigInt(body.parameters.amount);
   prepared.set(id,units);
   const ix=buildByteIncentiveTransfer({wallet:state.wallet,units:state.tamper?units+1n:units});
   return route.fulfill({json:{id,status:'prepared',expiresAt:new Date(Date.now()+120_000).toISOString(),instruction:{programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:ix.data.toString('base64')}}});
  }
  const intent=/\/providers\/byte-usdc-devnet\/incentive-intents\/([^/]+)(\/submit|\/reconcile)?$/.exec(path);
  if(intent?.[2]==='/submit'){
   const units=prepared.get(intent[1])!,bounty=state.markets[0].incentives!.options[0];
   state.usdc-=units;
   // Byte counts it once it is registered.
   if(state.registration==='registered'){bounty.amount=String(BigInt(bounty.amount)+units);bounty.backers=(bounty.backers??0)+1;}
   return route.fulfill({json:{signature:'3'.repeat(88),status:'submitted',registration:state.registration}});
  }
  // Reconciling a bounty finds it finalized on-chain.
  if(intent)return route.fulfill({json:{id:intent[1],status:intent[2]==='/reconcile'?'confirmed':'submitted',signature:'3'.repeat(88),expiresAt:new Date(Date.now()+60_000).toISOString(),registration:state.registration}});
  return route.fulfill({json:{}});
 });
 await page.setViewportSize(size);
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(`/byte-test-harness?wallet=${state.wallet}&method=crossmint`);
}

const signed=(page:Page)=>page.evaluate(()=>(window as unknown as {byteTestInstructions:unknown[]}).byteTestInstructions.length);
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
const shot=(page:Page,name:string)=>page.screenshot({path:test.info().outputPath(`${name}.png`)});
const card=(page:Page,title:string)=>page.locator('.phone-market',{hasText:title});
const addButton=(page:Page)=>card(page,'USDC market open?').getByRole('button',{name:'Add USDC bounty to Yes'});
async function openSheet(page:Page,amount?:string){
 await addButton(page).click();
 const sheet=page.getByRole('dialog',{name:'Add bounty'});
 if(amount!==undefined)await sheet.getByLabel('USDC to add').fill(amount);
 return sheet;
}

for(const size of sizes){
 const at=`${size.width}`;

 test(`PLOT market and market without backed option show no Add (${at})`,async({page})=>{
  const legacy=byteMarket('legacy',{incentives:{canAdd:false,backedOutcomeId:null,options:[{outcomeId:'yes',amount:'1500000',backers:null},{outcomeId:'no',amount:'0',backers:null}]}});
  const state=newState({markets:[legacy,plotMarket()]});
  await open(page,state,size);
  const byte=card(page,'USDC market legacy?');
  const chip=byte.locator('.phone-boost-chip');
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText('+1.5 USDC');
  await expect(chip).toContainText('Yes bounty: 1.5 USDC');
  await expect(byte).not.toContainText('No bounty');
  await expect(byte).not.toContainText(/backers?/);
  await expect(page.getByRole('button',{name:/bounty to/})).toHaveCount(0);
  await expect(card(page,'PLOT market?').locator('.phone-boost-chip')).toHaveCount(0);
  await fits(page);await shot(page,`bounty-no-add-legacy-and-plot-${at}`);
 });

 test(`bounty shows per option and adds with the managed wallet (${at})`,async({page})=>{
  const state=newState();
  await open(page,state,size);
  const byte=card(page,'USDC market open?');
  const chip=byte.locator('.phone-boost-chip');
  await expect(chip).toHaveCount(1);
  await expect(chip).toBeVisible();
  await expect(chip).toContainText('3 USDC');
  await expect(chip).toContainText('paid out by Byte if Yes wins · refunded otherwise');
  // The chip hangs on the backed option, inside the options row.
  expect(await chip.evaluate(node=>!!node.closest('.phone-outcomes')&&node.parentElement!.querySelector('.phone-outcome')!.textContent!.startsWith('Yes'))).toBe(true);
  // 30 px drawn, 44 px to touch: the touch area grows upward only, so the option below keeps 44 px of its own.
  expect(await addButton(page).evaluate(node=>{
   const r=node.getBoundingClientRect(),x=r.left+r.width/2,option=node.parentElement!.querySelector('.phone-outcome')!,o=option.getBoundingClientRect();
   return [r.top-13,r.bottom-1].every(y=>node.contains(document.elementFromPoint(x,y)))&&option.contains(document.elementFromPoint(x,r.bottom+1))&&o.bottom-r.bottom>=44;
  })).toBe(true);
  await fits(page);await shot(page,`bounty-card-${at}`);

  const sheet=await openSheet(page);
  await expect(sheet.getByText('Min 1 USDC · Max 20 USDC')).toBeVisible();
  await expect(sheet.getByText('Balance 10 USDC')).toBeVisible();
  const quick=(await sheet.getByRole('group',{name:'Quick amounts'}).getByRole('button').allTextContents()).filter(text=>text!=='Max');
  expect(quick).toEqual(['5','10']);
  await expect(sheet.getByText('Not a bet: you don’t win anything.')).toBeVisible();
  await expect(sheet.getByText('Otherwise')).toBeVisible();
  await expect(sheet.getByText('Refunded to your wallet')).toBeVisible();
  await sheet.getByLabel('USDC to add').fill('2');
  await expect(sheet.getByText('If Yes wins')).toBeVisible();
  await expect(sheet.getByText('Byte pays out 5 USDC')).toBeVisible();
  const confirm=sheet.getByRole('button',{name:/^Add 2 USDC/});
  await expect(confirm).toBeEnabled();
  await page.mouse.move(0,0);
  await fits(page);await shot(page,`bounty-sheet-${at}`);
  await confirm.click();
  await expect(sheet).toHaveCount(0);
  await expect(byte.getByRole('status').filter({hasText:'Bounty added: 2 USDC on Yes.'})).toBeVisible({timeout:15000});
  expect(await signed(page)).toBe(1);
  expect(state.prepares).toBe(1);
  // The next read of the feed carries the bounty.
  await expect(chip).toContainText('5 USDC');
  await fits(page);await shot(page,`bounty-added-${at}`);
 });

 test(`bounty limits and balance alert before signing (${at})`,async({page})=>{
  const state=newState({usdc:3n*USDC});
  await open(page,state,size);
  const sheet=await openSheet(page,'0.5');
  const confirm=sheet.getByRole('button',{name:/^Add /});
  await expect(sheet.getByRole('alert')).toHaveText('Minimum bounty is 1 USDC.');
  await expect(confirm).toBeDisabled();
  await sheet.getByLabel('USDC to add').fill('30');
  await expect(sheet.getByRole('alert')).toHaveText('Maximum bounty is 20 USDC.');
  await expect(confirm).toBeDisabled();
  await sheet.getByLabel('USDC to add').fill('4');
  await expect(sheet.getByRole('alert')).toHaveText('You don’t have enough USDC.');
  await expect(confirm).toBeDisabled();
  // No card top-up for a bounty.
  await expect(sheet.getByRole('button',{name:/by card/})).toHaveCount(0);
  await sheet.getByLabel('USDC to add').press('Enter');
  await page.mouse.move(0,0);
  await fits(page);await shot(page,`bounty-limit-alert-${at}`);
  expect(state.prepares).toBe(0);
  expect(await signed(page)).toBe(0);
 });

 test(`tampered bounty transfer is never signed (${at})`,async({page})=>{
  const state=newState({tamper:true});
  await open(page,state,size);
  const sheet=await openSheet(page,'2');
  await sheet.getByRole('button',{name:/^Add 2 USDC/}).click();
  await expect(page.getByRole('alert')).toContainText('Could not prepare your bounty. Nothing was charged.');
  expect(state.prepares).toBe(1);
  expect(await signed(page)).toBe(0);
  await expect(page.getByText(/^Bounty added/)).toHaveCount(0);
  await fits(page);await shot(page,`bounty-tampered-${at}`);
 });

 test(`double tap on Add bounty prepares and signs once (${at})`,async({page})=>{
  const state=newState();
  await open(page,state,size);
  const sheet=await openSheet(page,'2');
  await sheet.getByRole('button',{name:/^Add 2 USDC/}).dblclick();
  await expect(card(page,'USDC market open?').getByText('Bounty added: 2 USDC on Yes.')).toBeVisible({timeout:15000});
  await page.waitForTimeout(500);
  expect(state.prepares).toBe(1);
  expect(await signed(page)).toBe(1);
 });

 test(`registration pending and rejected copy (${at})`,async({page})=>{
  const state=newState({registration:'pending'});
  await open(page,state,size);
  const byte=card(page,'USDC market open?');
  await (await openSheet(page,'2')).getByRole('button',{name:/^Add 2 USDC/}).click();
  await expect(byte.getByRole('status').filter({hasText:'Registering your bounty with Byte…'})).toBeVisible({timeout:15000});
  await fits(page);await shot(page,`bounty-registering-${at}`);
  state.registration='rejected';
  await (await openSheet(page,'2')).getByRole('button',{name:/^Add 2 USDC/}).click();
  await expect(byte.getByRole('status').filter({hasText:"Byte did not record this bounty. We're getting your 2 USDC back; no action needed."})).toBeVisible({timeout:15000});
  expect(await signed(page)).toBe(2);
  await fits(page);await shot(page,`bounty-rejected-${at}`);
 });

 test(`a bounty still registering is followed after a reload until Byte records it (${at})`,async({page})=>{
  const state=newState({registration:'pending'});
  await open(page,state,size);
  const byte=card(page,'USDC market open?');
  await (await openSheet(page,'2')).getByRole('button',{name:/^Add 2 USDC/}).click();
  await expect(byte.getByRole('status').filter({hasText:'Registering your bounty with Byte…'})).toBeVisible({timeout:15000});
  // The page reloads: the signed bounty is checked again and its card says it is still registering.
  await page.reload();
  await expect(byte.getByRole('status').filter({hasText:'Registering your bounty with Byte…'})).toBeVisible({timeout:15000});
  await fits(page);
  // Byte records it: the card says so without another tap.
  state.registration='registered';
  await expect(byte.getByRole('status').filter({hasText:'Bounty added: 2 USDC on Yes.'})).toBeVisible({timeout:15000});
  expect(await signed(page)).toBe(0);
  expect(state.prepares).toBe(1);
  await fits(page);await shot(page,`bounty-followed-${at}`);
 });

 test(`closed market has no Add; closing while the sheet is open never signs; Byte down shows nothing charged (${at})`,async({page})=>{
  const state=newState({markets:[byteMarket('open'),byteMarket('locked',{twitchStatus:'locked',chainStatus:'locked'}),plotMarket()]});
  await open(page,state,size);
  const locked=card(page,'USDC market locked?');
  await expect(locked.locator('.phone-boost-chip')).toContainText('Yes bounty: ');
  await expect(locked.getByRole('button',{name:/bounty to/})).toHaveCount(0);
  // The window closed on Byte: the sheet says so and cannot confirm.
  state.quote={...window_(),open:false};
  let sheet=await openSheet(page,'2');
  await expect(sheet.getByRole('alert')).toHaveText('Bounties are closed for this market.');
  await expect(sheet.getByRole('button',{name:/^Add /})).toBeDisabled();
  await page.mouse.move(0,0);
  await fits(page);await shot(page,`bounty-window-closed-${at}`);
  await sheet.getByRole('button',{name:'Close'}).click();
  // The market closes after the sheet opened: the server refuses and nothing is signed.
  state.quote=window_();state.prepareStatus=409;
  sheet=await openSheet(page,'2');
  await sheet.getByRole('button',{name:/^Add 2 USDC/}).click();
  await expect(page.getByRole('alert')).toContainText('Bounties are closed for this market.');
  expect(await signed(page)).toBe(0);
  // Byte down when the sheet opens.
  state.quote=503;state.prepareStatus=null;
  sheet=await openSheet(page,'2');
  await expect(sheet.getByRole('alert')).toHaveText('Byte is unavailable. Nothing was charged.');
  await expect(sheet.getByRole('button',{name:/^Add /})).toBeDisabled();
  await page.mouse.move(0,0);
  await fits(page);await shot(page,`bounty-byte-down-${at}`);
  await sheet.getByRole('button',{name:'Close'}).click();
  // Byte down when confirming.
  state.quote=window_();state.prepareStatus=503;
  await (await openSheet(page,'2')).getByRole('button',{name:/^Add 2 USDC/}).click();
  await expect(page.getByRole('alert')).toContainText('Byte is unavailable. Nothing was charged.');
  expect(await signed(page)).toBe(0);
  // Bounties paused (Byte reports another escrow): said apart from Byte being down.
  state.prepareCode='incentives_paused';
  await (await openSheet(page,'2')).getByRole('button',{name:/^Add 2 USDC/}).click();
  await expect(page.getByRole('alert')).toContainText('Bounties are paused. Nothing was charged.');
  expect(await signed(page)).toBe(0);
 });

 test(`sheet confirm stays visible above the bottom edge (${at})`,async({page})=>{
  const state=newState();
  await open(page,state,size);
  const sheet=await openSheet(page);
  await sheet.getByLabel('USDC to add').focus();
  await sheet.getByLabel('USDC to add').fill('2');
  const confirm=sheet.getByRole('button',{name:/^Add 2 USDC/});
  await confirm.scrollIntoViewIfNeeded();
  const box=(await confirm.boundingBox())!,field=(await sheet.getByLabel('USDC to add').boundingBox())!;
  expect(box.y+box.height).toBeLessThanOrEqual(size.height);
  expect(field.y).toBeGreaterThanOrEqual(0);
  expect(box.height).toBeGreaterThanOrEqual(44);
  // The confirm button is the last control of the sheet, under the amount.
  expect(box.y).toBeGreaterThan(field.y);
 });

 test(`bounty result in My bets: paid, lost and voided (${at})`,async({page})=>{
  const settled=(id:string,fields:Record<string,unknown>)=>byteMarket(id,{closesAt:`2026-0${'abc'.indexOf(id[0])+1}-01T00:00:00Z`,incentives:{...backed(),canAdd:false},...fields});
  const position=(id:string,payout:bigint,chainStatus:Position['chainStatus']):Position=>({marketId:`byte:${id}`,optionId:'no',optionIndex:1,sequence:'1',stake:USDC.toString(),payout:payout.toString(),claimed:true,chainStatus});
  const state=newState({
   markets:[settled('a-paid',{twitchStatus:'resolved',chainStatus:'resolved',winnerId:'yes'}),settled('b-lost',{twitchStatus:'resolved',chainStatus:'resolved',winnerId:'no'}),settled('c-void',{twitchStatus:'canceled',chainStatus:'canceled'})],
   bytePositions:[position('a-paid',0n,'resolved'),position('b-lost',1_600_000n,'resolved'),position('c-void',USDC,'canceled')],
  });
  await open(page,state,size);
  await page.getByRole('button',{name:'My bets'}).click();
  const receipt=(title:string)=>page.getByRole('article',{name:`Resolution of ${title}`});
  const cases=[
   ['USDC market a-paid?','3 USDC paid out by Byte','paid'],
   ['USDC market b-lost?','Not paid · Yes lost · 3 USDC refunded to backers','not-paid'],
   ['USDC market c-void?','3 USDC refunded to backers · market voided','voided'],
  ] as const;
  for(const [title,text] of cases){
   const item=receipt(title),bounty=item.getByRole('region',{name:'Bounty result'});
   await expect(bounty.getByText('Yes bounty')).toBeVisible();
   await expect(bounty.getByText(text)).toBeVisible();
   await expect(bounty.getByText('Backers',{exact:true})).toBeVisible();
   // Icon and text, apart from the personal result, whose amounts never include the bounty.
   await expect(bounty.locator('svg').first()).toBeVisible();
   await expect(item.getByRole('region',{name:'Your result'})).not.toContainText(/bounty|backers/i);
   expect(await item.evaluate(node=>{const bounty=node.querySelector('[aria-label="Bounty result"]')!,personal=node.querySelector('[aria-label="Your result"]')!;return !bounty.contains(personal)&&!personal.contains(bounty);})).toBe(true);
  }
  await expect(receipt('USDC market a-paid?').getByLabel('Net −1 USDC')).toBeVisible();
  await expect(receipt('USDC market b-lost?').getByLabel('Net +0.6 USDC')).toBeVisible();
  await fits(page);
  for(const [title,,name] of cases)await receipt(title).screenshot({path:test.info().outputPath(`bounty-result-${name}-${at}.png`)});
 });
}
