import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {Keypair,PublicKey} from '@solana/web3.js';
import {buildIdlPlotInstruction,type PlotIdl} from '../src/plot/instructions.js';

test('a legacy failed operation unlocks the market after server recovery without another wallet submission',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),identity='d'.repeat(64);
 let recoveryRequests=0;
 let release!:()=>void;
 const recovery=new Promise<void>(resolve=>{release=resolve;});
 await page.addInitScript(({wallet,identity})=>{
  const scope=btoa(`${location.origin}|${wallet}`).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  localStorage.setItem(`plot.managed.intent.v1.${scope}`,JSON.stringify({key:'legacy-key',id:'legacy-intent',stage:'submitting',request:{wallet,operation:'place_prediction',parameters:{marketIdentity:identity,option:0,amount:'100',sequence:'0'}}}));
 },{wallet,identity});
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/reconcile')){recoveryRequests++;await recovery;await route.fulfill({json:{status:'failed'}});return;}
  if(path.endsWith('/account')){await route.fulfill({json:{wallet,balance:'3000',readStatus:'finalized',positions:[]}});return;}
  const market={id:'channel:recovery',broadcasterId:'channel',predictionId:'recovery',marketIdentity:identity,title:'Recovered market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'0'},{id:'no',label:'No',optionIndex:1,stake:'0'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'};
  await route.fulfill({json:path.endsWith('/markets')?{markets:[market]}:{packages:[]}});
 });
 await page.goto(`/plot-test-harness?wallet=${wallet}`);
 try{
  await expect.poll(()=>recoveryRequests).toBe(1);
  await expect(page.getByRole('button',{name:/Yes/})).toBeDisabled();
  release();
  await expect(page.getByText(/^Confirming your/)).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('Your last bet was not placed');
  await expect(page.getByRole('button',{name:/Yes/})).toBeEnabled();
  await page.getByRole('button',{name:/Yes/}).click();
  await page.getByLabel('PLOT to bet').fill('10');
  await expect(page.getByRole('button',{name:'Confirm bet'})).toBeEnabled();
  expect(await page.evaluate(()=>(window as unknown as {plotTestCalls?:number}).plotTestCalls??0)).toBe(0);
 }finally{release();}
});

test('on-chain bet recovers a lost registration response without signing twice',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey,program=new PublicKey('6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C'),mint=new PublicKey('BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE');
 const idl=JSON.parse(readFileSync('tests/fixtures/plot/idl-ae18a73.json','utf8')) as PlotIdl;idl.address=program.toBase58();
 const identity='a'.repeat(64);let submits=0,confirmed=false,resolved=false,claimed=false;
 const market={id:'channel:round',broadcasterId:'channel',predictionId:'round',marketIdentity:identity,title:'¿Gana?',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'0'},{id:'no',label:'No',optionIndex:1,stake:'0'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'};
 await page.route('**/plot-test-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const u=new URL(route.request().url());let json:unknown={};let status=200;
  if(u.pathname.endsWith('/markets'))json={markets:[resolved?{...market,twitchStatus:'resolved',chainStatus:'resolved',winnerId:'yes',streamerFee:'5',treasuryFee:'5'}:market]};
  else if(u.pathname.endsWith('/packages'))json={packages:[]};
  else if(u.pathname.endsWith('/account'))json={wallet:wallet.toBase58(),balance:claimed?'1090':confirmed?'900':'1000',readStatus:'finalized',positions:confirmed?[{marketId:market.id,optionId:'yes',optionIndex:0,sequence:'1',stake:'100',payout:resolved?'190':null,claimed,chainStatus:resolved?'resolved':'open'}]:[]};
  else if(u.pathname.endsWith('/managed-intents')){
   const operation=(route.request().postDataJSON() as {operation:'place_prediction'|'claim'}).operation;
   const ix=buildIdlPlotInstruction(idl,program,operation==='claim'?{operation,owner:wallet,mint,marketIdentity:Buffer.from(identity,'hex'),existingPosition:true}:{operation,owner:wallet,payer:wallet,allowOwnerPayer:true,mint,marketIdentity:Buffer.from(identity,'hex'),existingPosition:false,option:0,amount:100n,sequence:0n});
   json={id:'intent-id',status:'prepared',expiresAt:new Date(Date.now()+60000).toISOString(),instruction:{programId:program.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:ix.data.toString('base64')}};
  }else if(u.pathname.endsWith('/submit')){submits++;if(submits===1){status=503;json={error:'lost response'};}else{if(resolved)claimed=true;else confirmed=true;json={status:'confirmed'};}}
  else if(u.pathname.endsWith('/reconcile'))json={status:'confirmed'};
  await route.fulfill({status,json});
 });
 await page.goto(`/plot-test-harness?wallet=${wallet.toBase58()}`);
 await page.getByRole('button',{name:/Sí/}).click();await page.getByLabel('PLOT to bet').fill('100');await page.getByRole('button',{name:'Confirm bet'}).click();
 const card=page.locator('.phone-market',{hasText:'¿Gana?'});await expect(card.getByRole('status')).toHaveText('Confirming your bet: 100 PLOT on Sí…');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('alert')).toHaveCount(0);await expect(page.getByRole('button',{name:'Check transaction'})).toHaveCount(0);
 await expect(page.getByText(/^Confirming your/)).toHaveCount(0,{timeout:15000});
 await expect(page.getByRole('button',{name:'My bets'})).toBeVisible();await page.getByRole('button',{name:'My bets'}).click();
 await expect(page.getByRole('group',{name:'Your bet on ¿Gana?'}).getByRole('heading',{name:'¿Gana?'})).toBeVisible();
 await expect(page.getByText('100 PLOT',{exact:true})).toBeVisible();expect(submits).toBe(2);expect(await page.evaluate(()=>(window as unknown as {plotTestCalls:number}).plotTestCalls)).toBe(1);
 resolved=true;await expect(page.getByText('Total payout (includes stake)')).toBeVisible({timeout:15000});
 await expect(page.getByLabel('Net +90 PLOT')).toBeVisible();await page.getByRole('button',{name:'Prepare claim'}).click();
 await expect(page.getByRole('button',{name:'Claimed'})).toBeDisabled();expect(submits).toBe(3);expect(await page.evaluate(()=>(window as unknown as {plotTestCalls:number}).plotTestCalls)).toBe(2);
});

for(const serverConfirms of [true,false])test(`a bet needs few requests and shows as pending once signed (${serverConfirms?'submit confirms':'submit only registers'})`,async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey,program=new PublicKey('6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C'),mint=new PublicKey('BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'),identity='9'.repeat(64);
 const idl=JSON.parse(readFileSync('tests/fixtures/plot/idl-ae18a73.json','utf8')) as PlotIdl;idl.address=program.toBase58();
 const market={id:'channel:few',broadcasterId:'channel',predictionId:'few',marketIdentity:identity,title:'Few requests',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'0'},{id:'no',label:'No',optionIndex:1,stake:'0'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'};
 const requests:string[]=[];let confirmed=false,release!:()=>void;const submitted=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/plot/v1/','').replace('intent-id/','');requests.push(path);
  if(path==='managed-intents/warm'){expect(route.request().postDataJSON()).toEqual({wallet:wallet.toBase58(),marketIdentity:identity});await route.fulfill({status:404,json:{error:'Not found'}});return;}
  if(path==='markets'){await route.fulfill({json:{markets:[market]}});return;}
  if(path==='account'){await route.fulfill({json:{wallet:wallet.toBase58(),balance:confirmed?'900':'1000',readStatus:'finalized',positions:confirmed?[{marketId:market.id,optionId:'yes',optionIndex:0,sequence:'1',stake:'100',payout:null,claimed:false,chainStatus:'open'}]:[]}});return;}
  if(path==='managed-intents/submit'){await submitted;confirmed=serverConfirms;await route.fulfill({json:{signature:'2'.repeat(88),status:serverConfirms?'confirmed':'submitted'}});return;}
  if(path==='managed-intents/reconcile'){confirmed=true;await route.fulfill({json:{status:'confirmed'}});return;}
  if(path==='managed-intents'){
   const ix=buildIdlPlotInstruction(idl,program,{operation:'place_prediction',owner:wallet,payer:wallet,allowOwnerPayer:true,mint,marketIdentity:Buffer.from(identity,'hex'),existingPosition:false,option:0,amount:100n,sequence:0n});
   await route.fulfill({json:{id:'intent-id',status:'prepared',expiresAt:new Date(Date.now()+60000).toISOString(),instruction:{programId:program.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:ix.data.toString('base64')}}});return;
  }
  await route.fulfill({status:404,json:{}});
 });
 await page.goto(`/plot-test-harness?wallet=${wallet.toBase58()}`);
 const card=page.locator('.phone-market',{hasText:'Few requests'});
 await card.getByRole('button',{name:/Yes/}).click();await expect.poll(()=>requests.filter(r=>r==='managed-intents/warm').length).toBe(1);
 await page.getByLabel('PLOT to bet').fill('100');requests.length=0;
 await page.getByRole('button',{name:'Confirm bet'}).click();
 try{
  // Signed but not accepted by the server yet: the sheet is gone and the bet is pending, not placed.
  await expect(card.getByRole('status')).toHaveText('Confirming your bet: 100 PLOT on Yes…');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card.locator('[data-chosen="true"]')).toHaveCount(0);
 }finally{release();}
 await expect(card.getByRole('status')).toHaveCount(0);
 await expect(card.locator('[data-chosen="true"]')).toContainText('100 PLOT');
 // The public market list also refreshes by itself every 10 s, so it may appear once more.
 expect(requests.filter(r=>r!=='markets')).toEqual(['managed-intents','managed-intents/submit',...(serverConfirms?[]:['managed-intents/reconcile']),'account']);
 expect(requests.filter(r=>r==='markets').length).toBeLessThanOrEqual(2);
 expect(await page.evaluate(()=>(window as unknown as {plotTestCalls:number}).plotTestCalls)).toBe(1);
});

test('a restored managed wallet does not hijack a Phantom session',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),other=Keypair.generate().publicKey.toBase58();let calls=0;
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{if(new URL(route.request().url()).pathname.endsWith('/account'))calls++;await route.fulfill({json:{markets:[],packages:[]}});});
 await page.goto(`/plot-test-harness?wallet=${wallet}&managedWallet=${other}&method=phantom`);
 await expect(page.getByRole('button',{name:'Connect Phantom to bet'})).toBeVisible();
 await expect(page.getByText(/no coincide|does not match/i)).toHaveCount(0);
 expect(calls).toBe(0);
});

test('managed sign-in loads the account once and never asks for Phantom',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),identity='b'.repeat(64);let marketReads=0,accountReads=0;
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;let body:unknown={};
  if(path.endsWith('/markets')){marketReads++;body={markets:[{id:'channel:round',broadcasterId:'channel',broadcasterLogin:'fixture',broadcasterName:'Fixture',predictionId:'round',marketIdentity:identity,title:'Public market loads',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'0'},{id:'no',label:'No',optionIndex:1,stake:'0'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'}]};}
  if(path.endsWith('/packages'))body={packages:[]};
  if(path.endsWith('/account')){accountReads++;body={wallet,balance:'1000',readStatus:'finalized',positions:[]};}
  await route.fulfill({json:body});
 });
 await page.goto(`/plot-test-harness?wallet=${wallet}`);
 await expect(page.getByText('Public market loads')).toBeVisible();
 await expect(page.getByRole('button',{name:'Connect Phantom to bet'})).toHaveCount(0);
 expect(marketReads).toBe(2);
 expect(accountReads).toBe(1);
});


test('markets render while a slow account read and provider updates are pending',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58();let accountReads=0;
 let releaseAccount!:()=>void;
 const accountReady=new Promise<void>(resolve=>{releaseAccount=resolve;});
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/account')){
   accountReads++;await accountReady;
   await route.fulfill({json:{wallet,balance:'1000',readStatus:'finalized',positions:[]}});return;
  }
  await route.fulfill({json:path.endsWith('/markets')?{markets:[{id:'channel:slow',broadcasterId:'channel',predictionId:'slow',marketIdentity:'c'.repeat(64),title:'Visible while balance loads',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'0'},{id:'no',label:'No',optionIndex:1,stake:'0'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'}]}:{packages:[]}});
 });
 await page.clock.install();
 await page.goto(`/plot-test-harness?wallet=${wallet}`);
 try{
  await expect(page.getByText('Visible while balance loads')).toBeVisible();
  await expect(page.getByText('Connecting your Plot wallet…')).toHaveCount(0);
  await expect.poll(()=>accountReads).toBe(1);
  await page.evaluate(()=>window.dispatchEvent(new Event('plot-test-wallet-update')));
  await page.clock.fastForward(40000);
  expect(accountReads).toBe(1);
  await expect(page.getByRole('button',{name:/Yes/})).toBeDisabled();
  releaseAccount();
  await expect(page.getByRole('button',{name:/Yes/})).toBeEnabled();
 }finally{releaseAccount();}
});

test('a market past its close time shows Closed and takes no bets while still open on-chain',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58();let intents=0;
 const base={broadcasterId:'channel',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'0'},{id:'no',label:'No',optionIndex:1,stake:'0'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,timeoutAt:'2100-01-02T00:00:00Z'};
 const markets=[{...base,id:'channel:expired',predictionId:'expired',marketIdentity:'e'.repeat(64),title:'Expired market',closesAt:new Date(Date.now()-60_000).toISOString()},{...base,id:'channel:live',predictionId:'live',marketIdentity:'f'.repeat(64),title:'Live market',options:[{id:'a',label:'Arriba',optionIndex:0,stake:'0'},{id:'b',label:'Abajo',optionIndex:1,stake:'0'}],closesAt:'2100-01-01T00:00:00Z'}];
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/managed-intents'))intents++;
  await route.fulfill({json:path.endsWith('/markets')?{markets}:path.endsWith('/account')?{wallet,balance:'1000',readStatus:'finalized',positions:[]}:{packages:[]}});
 });
 await page.goto(`/plot-test-harness?wallet=${wallet}`);
 const expired=page.locator('.phone-market',{hasText:'Expired market'}),live=page.locator('.phone-market',{hasText:'Live market'});
 await expect(live.getByRole('button',{name:/Arriba/})).toBeEnabled();
 await expect(expired.locator('.phone-status')).toHaveText('Closed');
 await expect(expired.getByRole('button',{name:/Sí/})).toBeDisabled();
 await expect(expired.getByRole('button',{name:/No/})).toBeDisabled();
 expect(intents).toBe(0);
});
