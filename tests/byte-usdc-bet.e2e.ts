import {test,expect,type Page} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';
import {BYTE_USDC_MINT,buildPlaceBetToken} from '../src/markets/byte/program.js';

const USDC=1_000_000n;
const sizes=[{width:360,height:800},{width:320,height:740}];
const usdcAsset={id:BYTE_USDC_MINT,symbol:'USDC',decimals:6};
let bundle:Promise<string>|undefined;
const harness=()=>bundle??=build({entryPoints:['tests/fixtures/byte-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}}).then(result=>result.outputFiles[0].text);

type Position={marketId:string;optionId:string;optionIndex:number;sequence:string;stake:string;payout:string|null;claimed:boolean;chainStatus:'open'|'locked'|'resolved'|'canceled'};
type Market=Record<string,unknown>&{id:string;chainStatus:string;twitchStatus:string};
type State={
 wallet:string;
 markets:Market[];
 /** USDC of the session wallet, in base units: the Byte account balance and the on-chain read. */
 usdc:bigint;
 bytePositions:Position[];
 plotPositions:Position[];
 tamper:boolean;
 onramp:'order'|'enough_usdc'|'closed';
 onramps:number;
 prepares:number;
};

const venueAccount=Keypair.generate().publicKey.toBase58();
function byteMarket(id:string,fields:Record<string,unknown>={}):Market{
 return {id:`byte:${id}`,broadcasterId:'byte',broadcasterLogin:'bytecaster',broadcasterName:'Bytecaster',predictionId:id,marketIdentity:Buffer.from(id.padEnd(32,'0')).toString('hex').slice(0,64),title:`USDC market ${id}?`,options:[{id:'yes',label:'Yes',optionIndex:0,stake:'4000000'},{id:'no',label:'No',optionIndex:1,stake:'6000000'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:0,streamerBps:0,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T20:30:00Z',timeoutAt:'2100-01-02T00:00:00Z',providerId:'byte-usdc-devnet',asset:usdcAsset,venue:{by:'Byte',account:venueAccount,minBet:'100000',maxBet:'25000000',maxPool:'500000000'},...fields};
}
const plotMarket=(fields:Record<string,unknown>={}):Market=>({id:'plot:round',broadcasterId:'plot',broadcasterLogin:'plotcaster',broadcasterName:'Plotcaster',predictionId:'round',marketIdentity:'c'.repeat(64),title:'PLOT market?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'100'},{id:'no',label:'No',optionIndex:1,stake:'100'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z',providerId:'solana-devnet',asset:{id:'PLOT',symbol:'PLOT',decimals:0},...fields});

function newState(fields:Partial<State>={}):State{
 return {wallet:Keypair.generate().publicKey.toBase58(),markets:[byteMarket('open'),plotMarket()],usdc:10n*USDC,bytePositions:[],plotPositions:[],tamper:false,onramp:'order',onramps:0,prepares:0,...fields};
}

/** Serves the API from `state`, as the server would, without network or Byte. */
async function open(page:Page,state:State,size:{width:number;height:number},method='crossmint'){
 const script=await harness();
 await page.route('**/byte-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/byte-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><link rel="stylesheet" href="/funding.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/byte-test-harness.js"></script>'}));
 const prepared=new Map<string,{amount:bigint;option:number;sequence:bigint}>();
 await page.route('**/api/managed-wallet/**',route=>route.fulfill(new URL(route.request().url()).pathname.endsWith('/usdc-balance')?{json:{units:state.usdc.toString()}}:{json:{blockhash:'11111111111111111111111111111111'}}));
 await page.route('**/api/plot/v1/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  if(path.endsWith('/markets'))return route.fulfill({json:{markets:state.markets}});
  if(path.endsWith('/account'))return route.fulfill({json:url.searchParams.get('providerId')==='byte-usdc-devnet'
   ?{wallet:state.wallet,balance:state.usdc.toString(),readStatus:'finalized',positions:state.bytePositions}
   :{wallet:state.wallet,balance:'1000',readStatus:'finalized',positions:state.plotPositions}});
  if(path.endsWith('/providers/byte-usdc-devnet/managed-intents')){
   const body=route.request().postDataJSON() as {parameters:{option:number;amount:string;sequence:string}};
   const id=`intent-${++state.prepares}`,amount=BigInt(body.parameters.amount),option=body.parameters.option,sequence=BigInt(body.parameters.sequence);
   prepared.set(id,{amount,option,sequence});
   const ix=buildPlaceBetToken({market:venueAccount,bettor:state.wallet,option,amount:state.tamper?amount+1n:amount,nonce:sequence,minWeight:0n});
   return route.fulfill({json:{id,status:'prepared',expiresAt:new Date(Date.now()+120_000).toISOString(),instruction:{programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:ix.data.toString('base64')}}});
  }
  const submit=/\/providers\/byte-usdc-devnet\/managed-intents\/([^/]+)\/submit$/.exec(path);
  if(submit){
   const bet=prepared.get(submit[1])!,market=state.markets[0];
   const previous=state.bytePositions.find(p=>p.marketId===market.id);
   state.usdc-=bet.amount;
   state.bytePositions=[{marketId:market.id,optionId:bet.option===0?'yes':'no',optionIndex:bet.option,sequence:String(bet.sequence+1n),stake:String(BigInt(previous?.stake??'0')+bet.amount),payout:null,claimed:false,chainStatus:'open'}];
   return route.fulfill({json:{status:'confirmed'}});
  }
  if(path.endsWith('/reconcile'))return route.fulfill({json:{status:'confirmed'}});
  if(/\/markets\/[^/]+\/[^/]+\/actions\/[^/]+\/onramp$/.test(path)){
   state.onramps++;
   // The client's balance was stale: on chain the wallet already holds enough.
   if(state.onramp==='enough_usdc'){state.usdc=10n*USDC;return route.fulfill({status:409,json:{error:'The wallet already has enough USDC',code:'enough_usdc'}});}
   if(state.onramp==='closed')return route.fulfill({status:409,json:{error:'Market is closed',code:'provider_error'}});
   return route.fulfill({json:{orderId:'order-1',clientSecret:'secret',amountUsd:'2.15',amountUsdc:'2'}});
  }
  return route.fulfill({json:{}});
 });
 await page.setViewportSize(size);
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(`/byte-test-harness?wallet=${state.wallet}&method=${method}`);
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
async function openSheet(page:Page,amount:string){
 await card(page,'USDC market open?').getByRole('button',{name:/Yes/}).click();
 const sheet=page.getByRole('dialog',{name:'Confirm bet'});
 await sheet.getByLabel('USDC to bet').fill(amount);
 return sheet;
}

for(const size of sizes){
 const at=`${size.width}`;

 test(`managed bet in USDC at 360 and 320 (${at})`,async({page})=>{
  const state=newState();
  await open(page,state,size);
  const sheet=await openSheet(page,'2');
  for(const text of ['Limits','Min 0.1 · max 25 USDC per bet','Closes','Network fee','Paid in SOL · Plot adds the SOL if your wallet has none','Byte sets the payout from the final pool and when you bet. You see it after the result.'])await expect(sheet.getByText(text,{exact:true})).toBeVisible();
  await expect(sheet.getByText('Balance 10 USDC')).toBeVisible();
  await expect(sheet.getByText(/ wins/)).toHaveCount(0);
  await expect(sheet.getByText(/%/)).toHaveCount(0);
  await fits(page);await shot(page,`bet-sheet-${at}`);
  await sheet.getByRole('button',{name:/Confirm bet/}).click();
  await expect(card(page,'USDC market open?').getByText('you bet 2 USDC')).toBeVisible({timeout:15000});
  expect(await signed(page)).toBe(1);
  // The PLOT market in the same list keeps its own unit.
  await expect(card(page,'PLOT market?').getByText('PLOT at stake')).toBeVisible();
  await fits(page);await shot(page,`bet-placed-${at}`);
 });

 test(`tampered instruction is never signed (${at})`,async({page})=>{
  const state=newState({tamper:true});
  await open(page,state,size);
  const sheet=await openSheet(page,'2');
  await sheet.getByRole('button',{name:/Confirm bet/}).click();
  await expect(page.getByRole('alert')).toContainText('Could not prepare your bet. Nothing was charged.');
  expect(await signed(page)).toBe(0);
  await expect(page.getByText(/^Confirming your/)).toHaveCount(0);
  await fits(page);await shot(page,`bet-tampered-${at}`);
 });

 test(`bet limits disable confirming with an alert (${at})`,async({page})=>{
  const state=newState({usdc:40n*USDC});
  await open(page,state,size);
  const sheet=await openSheet(page,'0.05');
  await expect(sheet.getByRole('alert')).toHaveText('Minimum bet is 0.1 USDC.');
  await expect(sheet.getByRole('button',{name:/Confirm bet/})).toBeDisabled();
  await sheet.getByLabel('USDC to bet').fill('30');
  await expect(sheet.getByRole('alert')).toHaveText('Maximum bet is 25 USDC.');
  await expect(sheet.getByRole('button',{name:/Confirm bet/})).toBeDisabled();
  await fits(page);await shot(page,`bet-limit-${at}`);
  await sheet.getByLabel('USDC to bet').fill('25');
  await expect(sheet.getByRole('alert')).toHaveCount(0);
  await expect(sheet.getByRole('button',{name:/Confirm bet/})).toBeEnabled();
  // Max never goes over the per-bet cap, even with a larger balance.
  await sheet.getByRole('group',{name:'Quick amounts'}).getByRole('button',{name:'Max'}).click();
  await expect(sheet.getByLabel('USDC to bet')).toHaveValue('25');
  await expect(sheet.getByRole('alert')).toHaveCount(0);
 });

 test(`Byte card shows no Plot fee and quick amounts fit the cap with a top-up (${at})`,async({page})=>{
  const state=newState({usdc:0n});
  await open(page,state,size);
  const byte=card(page,'USDC market open?');
  await expect(byte.getByText('Fees included by Byte',{exact:true})).toBeVisible();
  await expect(byte.getByText(/Fee \d/)).toHaveCount(0);
  // A PLOT market keeps its fee.
  await expect(card(page,'PLOT market?').getByText('Fee 4%',{exact:true})).toBeVisible();
  await byte.getByRole('button',{name:/Yes/}).click();
  const sheet=page.getByRole('dialog',{name:'Confirm bet'}),quick=sheet.getByRole('group',{name:'Quick amounts'});
  const presets=(await quick.getByRole('button').allTextContents()).filter(text=>text!=='Max');
  expect(presets.length).toBeGreaterThan(0);
  for(const preset of presets)expect(Number(preset)).toBeLessThanOrEqual(25);
  // With 0 USDC and a card top-up on offer, no quick amount is disabled.
  for(const button of await quick.getByRole('button').all())await expect(button).toBeEnabled();
  await quick.getByRole('button',{name:presets[0],exact:true}).click();
  await expect(sheet.getByLabel('USDC to bet')).toHaveValue(presets[0]);
  await expect(sheet.getByRole('button',{name:/by card$/})).toBeEnabled();
  await quick.getByRole('button',{name:'Max'}).click();
  await expect(sheet.getByLabel('USDC to bet')).toHaveValue('25');
  await expect(sheet.getByRole('button',{name:'Add 25 USDC by card'})).toBeEnabled();
  // Desktop hover squeezes the button under the pointer; measure it at rest, as on a phone.
  await page.mouse.move(0,0);
  await fits(page);await shot(page,`bet-presets-${at}`);
 });

 test(`short balance tops up by card and confirms again (${at})`,async({page})=>{
  const state=newState({usdc:USDC});
  await open(page,state,size);
  const sheet=await openSheet(page,'3');
  await expect(sheet.getByRole('button',{name:'Add 2 USDC by card'})).toBeEnabled();
  await fits(page);await shot(page,`top-up-offer-${at}`);
  await sheet.getByRole('button',{name:'Add 2 USDC by card'}).click();
  const pay=page.getByRole('dialog',{name:'Pay by card'});
  await expect(pay.getByTestId('checkout')).toHaveText('Checkout order-1');
  await expect(pay.getByText('You need 2 more USDC for this bet.')).toBeVisible();
  await expect(pay.getByRole('status')).toHaveText('Waiting for your USDC…');
  await expect(pay.getByRole('heading',{name:'Pay 2.15 USD by card'})).toBeVisible();
  expect(state.onramps).toBe(1);expect(await signed(page)).toBe(0);
  await fits(page);await shot(page,`top-up-waiting-${at}`);
  state.usdc=3n*USDC;
  await expect(pay.getByRole('status')).toHaveText('Your USDC arrived.',{timeout:15000});
  await fits(page);await shot(page,`top-up-arrived-${at}`);
  await pay.getByRole('button',{name:'Confirm bet 3 USDC'}).click();
  await expect(card(page,'USDC market open?').getByText('you bet 3 USDC')).toBeVisible({timeout:15000});
  expect(await signed(page)).toBe(1);
  // The bet is prepared and validated again before signing.
  expect(state.prepares).toBe(2);
 });

 test(`a double tap on the top-up opens one order (${at})`,async({page})=>{
  const state=newState({usdc:USDC});
  await open(page,state,size);
  const sheet=await openSheet(page,'3');
  await sheet.getByRole('button',{name:'Add 2 USDC by card'}).dblclick();
  await expect(page.getByRole('dialog',{name:'Pay by card'}).getByTestId('checkout')).toBeVisible();
  await page.waitForTimeout(500);
  expect(state.onramps).toBe(1);
 });

 test(`a market that closes during the top-up never signs (${at})`,async({page})=>{
  const state=newState({usdc:USDC});
  await open(page,state,size);
  const sheet=await openSheet(page,'3');
  await sheet.getByRole('button',{name:'Add 2 USDC by card'}).click();
  const pay=page.getByRole('dialog',{name:'Pay by card'});
  await expect(pay.getByRole('status')).toHaveText('Waiting for your USDC…');
  state.markets=[byteMarket('open',{twitchStatus:'locked',chainStatus:'locked'}),plotMarket()];
  await expect(pay.getByRole('status')).toHaveText('This market closed before your USDC arrived. The USDC stays in your wallet.',{timeout:25000});
  await expect(pay.getByRole('button',{name:/Confirm bet/})).toHaveCount(0);
  state.usdc=3n*USDC;await page.waitForTimeout(4500);
  expect(await signed(page)).toBe(0);
  await fits(page);await shot(page,`top-up-closed-${at}`);
 });

 test(`enough USDC goes straight to confirming (${at})`,async({page})=>{
  const state=newState({usdc:USDC,onramp:'enough_usdc'});
  await open(page,state,size);
  const sheet=await openSheet(page,'3');
  await sheet.getByRole('button',{name:'Add 2 USDC by card'}).click();
  await expect(card(page,'USDC market open?').getByText('you bet 3 USDC')).toBeVisible({timeout:15000});
  await expect(page.getByRole('dialog',{name:'Pay by card'})).toHaveCount(0);
  expect(state.onramps).toBe(1);expect(await signed(page)).toBe(1);
 });

 test(`settlement states at 360 and 320 (${at})`,async({page})=>{
  const resolved=(id:string,winnerId:string)=>byteMarket(id,{twitchStatus:'resolved',chainStatus:'resolved',winnerId,closesAt:`2026-0${'abcde'.indexOf(id[0])+1}-01T00:00:00Z`});
  const canceled=(id:string)=>byteMarket(id,{twitchStatus:'canceled',chainStatus:'canceled',closesAt:`2026-0${'abcde'.indexOf(id[0])+1}-01T00:00:00Z`});
  const position=(id:string,stake:bigint,payout:bigint|null,claimed:boolean,chainStatus:Position['chainStatus']):Position=>({marketId:`byte:${id}`,optionId:'yes',optionIndex:0,sequence:'1',stake:stake.toString(),payout:payout===null?null:payout.toString(),claimed,chainStatus});
  const state=newState({
   markets:[resolved('a-pending','yes'),resolved('b-paid','yes'),resolved('c-lost','no'),canceled('d-void'),canceled('e-refunded'),plotMarket({twitchStatus:'resolved',chainStatus:'resolved',winnerId:'yes',streamerFee:'2',treasuryFee:'2',closesAt:'2025-01-01T00:00:00Z'})],
   bytePositions:[position('a-pending',2n*USDC,null,false,'resolved'),position('b-paid',USDC,1_800_000n,true,'resolved'),position('c-lost',1_500_000n,0n,true,'resolved'),position('d-void',500_000n,500_000n,false,'canceled'),position('e-refunded',250_000n,250_000n,true,'canceled')],
   plotPositions:[{marketId:'plot:round',optionId:'yes',optionIndex:0,sequence:'1',stake:'100',payout:'190',claimed:true,chainStatus:'resolved'}],
  });
  await open(page,state,size);
  await page.getByRole('button',{name:'My bets'}).click();
  const receipt=(title:string)=>page.getByRole('article',{name:`Resolution of ${title}`});
  const pending=receipt('USDC market a-pending?');
  await expect(pending.getByText('Payout pending')).toBeVisible();
  await expect(pending.getByText('Byte sends it to your wallet automatically.')).toBeVisible();
  await expect(pending.locator('dd',{hasText:'Pending'})).toHaveCount(2);
  await expect(pending.getByText('Included by Byte in the payout')).toBeVisible();
  const paid=receipt('USDC market b-paid?');
  await expect(paid.getByLabel('Net +0.8 USDC')).toBeVisible();
  await expect(paid.getByRole('status')).toHaveText('Paid to your wallet');
  await expect(paid.getByText('1.8 USDC',{exact:true})).toBeVisible();
  const lost=receipt('USDC market c-lost?');
  await expect(lost.getByText('Your net loss')).toBeVisible();
  await expect(lost.getByLabel('Net −1.5 USDC')).toBeVisible();
  await expect(lost.locator('dd').getByText('−1.5 USDC',{exact:true})).toBeVisible();
  await expect(lost.locator('dd').getByText('0 USDC',{exact:true})).toBeVisible();
  await expect(lost.getByRole('status')).toHaveCount(0);
  const voided=receipt('USDC market d-void?');
  await expect(voided.getByText('Bet refunded · No gain or loss')).toBeVisible();
  await expect(voided.getByText('Total payout (refund)')).toBeVisible();
  await expect(voided.getByRole('status')).toHaveText('Sending your refund to your wallet…');
  const refunded=receipt('USDC market e-refunded?');
  await expect(refunded.getByRole('status')).toHaveText('Refunded to your wallet');
  await expect(refunded.getByText('0.25 USDC',{exact:true}).first()).toBeVisible();
  // The market result is text on every option, apart from the personal result.
  for(const [item,texts] of [[pending,['Won','Lost']],[paid,['Won','Lost']],[lost,['Lost','Won']],[voided,['Voided','Voided']],[refunded,['Voided','Voided']]] as const)
   await expect(item.getByLabel('Market result').locator('.resolution-outcome > span:last-child')).toHaveText([...texts]);
  // A PLOT position stays in PLOT next to them.
  await expect(receipt('PLOT market?').getByLabel('Net +90 PLOT')).toBeVisible();
  await fits(page);
  for(const [item,name] of [[pending,'won-pending'],[paid,'won-paid'],[lost,'lost'],[voided,'void-pending'],[refunded,'void-refunded'],[receipt('PLOT market?'),'plot']] as const)await item.screenshot({path:test.info().outputPath(`settlement-${name}-${at}.png`)});
 });
}

for(const size of sizes)test(`Phantom on mobile without an injected wallet opens Plot inside Phantom (${size.width})`,async({browser})=>{
 const context=await browser.newContext({userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1',viewport:size});
 const page=await context.newPage();
 try{
  const state=newState();
  await open(page,state,size,'phantom');
  await expect(page.getByText('To bet with this wallet, open Plot inside Phantom.')).toBeVisible();
  const link=page.getByRole('link',{name:'Open in Phantom'});
  await expect(link).toBeVisible();
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(card(page,'USDC market open?').getByRole('button',{name:/Yes/})).toBeDisabled();
  await fits(page);await shot(page,`phantom-mobile-${size.width}`);
 }finally{await context.close();}
});
