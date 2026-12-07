import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {Keypair,PublicKey} from '@solana/web3.js';
import {buildIdlPlotInstruction,type PlotIdl} from '../src/plot/instructions.js';

/** The client also reads the account of each provider lane (`?providerId=`); these markets are PLOT, so that lane holds nothing. */
const laneAccount=(url:string,wallet:string)=>new URL(url).searchParams.has('providerId')?{wallet,balance:'0',readStatus:'finalized',positions:[]}:null;

test('reflects a confirmed managed bet within 2 s',async({page})=>{
 // Línea de base #135: hoy la card no refleja una apuesta confirmada sin finalizar. T3 quita test.fail().
 test.fail();
 await page.setViewportSize({width:360,height:800});
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey,program=new PublicKey('6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C'),mint=new PublicKey('BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'),identity='5'.repeat(64);
 const idl=JSON.parse(readFileSync('tests/fixtures/plot/idl-ae18a73.json','utf8')) as PlotIdl;idl.address=program.toBase58();
 const market={id:'channel:rain',broadcasterId:'channel',predictionId:'rain',marketIdentity:identity,title:'Will it rain?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'300'},{id:'no',label:'No',optionIndex:1,stake:'200'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'};
 // Finalization never arrives during the measurement: /reconcile stays held until the test ends.
 let release!:()=>void;const finalized=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',async route=>{
  const u=new URL(route.request().url()),path=u.pathname.replace('/api/plot/v1/','').replace('intent-id/','');
  if(path==='markets/stream'){await route.abort();return;}
  if(path==='markets'){await route.fulfill({json:{markets:[market]}});return;}
  if(path==='packages'){await route.fulfill({json:{packages:[]}});return;}
  if(path==='account'){await route.fulfill({json:laneAccount(u.href,wallet.toBase58())??{wallet:wallet.toBase58(),balance:'3000',readStatus:'finalized',positions:[]}});return;}
  if(path==='managed-intents/submit'){await new Promise(resolve=>setTimeout(resolve,400));await route.fulfill({json:{status:'submitted'}});return;}
  if(path==='managed-intents/reconcile'){await finalized;await route.fulfill({json:{status:'submitted'}}).catch(()=>{});return;}
  if(path==='managed-intents'&&route.request().method()==='POST'){
   const ix=buildIdlPlotInstruction(idl,program,{operation:'place_prediction',owner:wallet,payer:wallet,allowOwnerPayer:true,mint,marketIdentity:Buffer.from(identity,'hex'),existingPosition:false,option:0,amount:100n,sequence:0n});
   await route.fulfill({json:{id:'intent-id',status:'prepared',expiresAt:new Date(Date.now()+60000).toISOString(),instruction:{programId:program.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:ix.data.toString('base64')}}});return;
  }
  await route.fulfill({status:404,json:{}});
 });
 try{
  await page.goto(`/plot-test-harness?wallet=${wallet.toBase58()}`);
  const card=page.locator('.phone-market',{hasText:'Will it rain?'});
  await expect(card).toContainText('500 PLOT at stake');
  await page.evaluate(()=>{
   const w=window as unknown as {plotReflectedAt?:number};
   const check=()=>{
    if(w.plotReflectedAt!==undefined)return;
    const shown=[...document.querySelectorAll('.phone-market')].find(el=>el.textContent?.includes('Will it rain?'))?.textContent??'';
    if(shown.includes('you bet 100 PLOT')&&shown.includes('Confirming')&&shown.includes('600 PLOT at stake'))w.plotReflectedAt=performance.now();
   };
   new MutationObserver(check).observe(document.body,{subtree:true,childList:true,characterData:true});
  });
  await card.getByRole('button',{name:/Yes/}).click();
  await page.getByLabel('PLOT to bet').fill('100');
  await page.getByRole('button',{name:'Confirm bet'}).click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {plotReflectedAt?:number}).plotReflectedAt),{timeout:10_000}).toBeDefined();
  const ms=await page.evaluate(()=>{const w=window as unknown as {plotReflectedAt:number;plotTestSignedAt:number};return w.plotReflectedAt-w.plotTestSignedAt;});
  test.info().annotations.push({type:'reflection-ms',description:String(ms)});
  expect(ms).toBeLessThanOrEqual(2000);
 }finally{release();}
});
