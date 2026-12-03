import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {prepareSolPayment} from '../src/cloud/plot/sol-payment.js';

test('Phantom signs the chosen SOL payment once and the PLOT credit is reconciled',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/phantom-funding-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const payer=Keypair.generate(),wallet=payer.publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58(),id='a'.repeat(64);let signs=0,sends=0,quotes=0;
 const tx=prepareSolPayment({id,wallet,recipient,lamports:5000000,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 await page.exposeBinding('signTestTransaction',(_source,bytes:number[])=>{signs++;const t=Transaction.from(Buffer.from(bytes));t.partialSign(payer);return Array.from(t.serialize());});
 await page.addInitScript(({address,publicKey})=>{const account={address,publicKey:new Uint8Array(publicKey),chains:['solana:devnet'],features:['solana:signMessage','solana:signTransaction']};const wallet={version:'1.0.0',name:'Phantom',icon:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',chains:['solana:devnet'],accounts:[account],features:{'standard:connect':{version:'1.0.0',connect:async()=>({accounts:[account]})},'solana:signMessage':{version:'1.0.0',signMessage:async()=>[]},'solana:signTransaction':{version:'1.0.0',supportedTransactionVersions:['legacy'],signTransaction:async({transaction}:{transaction:Uint8Array})=>[{signedTransaction:new Uint8Array(await (window as unknown as {signTestTransaction:(bytes:number[])=>Promise<number[]>}).signTestTransaction(Array.from(transaction)))}]}}};window.addEventListener('wallet-standard:app-ready',(event:Event)=>(event as CustomEvent<{register:(w:unknown)=>void}>).detail.register(wallet));},{address:wallet,publicKey:Array.from(payer.publicKey.toBytes())});
 await page.route('**/phantom-funding.js',r=>r.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/phantom-funding-test',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/phantom-funding.js"></script>'}));
 await page.route('**/api/account/me',r=>r.fulfill({json:{wallet}}));
 await page.route('**/api/plot/v1/**',async r=>{const path=new URL(r.request().url()).pathname;let result:unknown;
  if(path.endsWith('/packages'))result={network:'devnet',solEnabled:true,packages:[{id:'plot-3000',lamports:'5000000'}]};
  else if(path.endsWith('/orders')){expect(r.request().postDataJSON().package).toBe('plot-3000');result={id,wallet,amount:'3000'};}
  else if(path.endsWith('/prepare')&&++quotes===1){await r.fulfill({status:503,json:{error:'unavailable'}});return;}
  else if(path.endsWith('/prepare'))result={transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'5000000',expiresAt:new Date(Date.now()+60000).toISOString()};
  else if(path.endsWith('/broadcast')){sends++;const signed=Transaction.from(Buffer.from(r.request().postDataJSON().transaction,'base64'));expect(signed.verifySignatures()).toBe(true);result={signature:bs58.encode(signed.signature!)};}
  else result={wallet,amount:'3000',finalized:true};await r.fulfill({json:result});});
 await page.goto('/phantom-funding-test');await page.getByRole('radio',{name:/3[.,]000 PLOT/}).check();await page.getByRole('button',{name:'Review Phantom purchase'}).click();
 // A failed quote is not a dead end: nothing was charged and it can be asked again.
 await expect(page.getByText('We could not get the price of this purchase. You were not charged.')).toBeVisible();await expect(page.getByRole('button',{name:'Cancel'})).toBeEnabled();await page.getByRole('button',{name:'Try again'}).click();
 await page.getByRole('button',{name:'Confirm with Phantom'}).click();await expect(page.getByText('PLOT purchase confirmed.')).toBeVisible();expect(signs).toBe(1);expect(sends).toBe(1);
});
