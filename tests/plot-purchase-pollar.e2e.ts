import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';
import {PLOT_PACKAGES} from '../src/plot/packages.js';

test('purchase binds the selected package to USDC and waits for mint finality',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();let confirmations=0,createdPackage='';
 await page.route('**/plot-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-purchase-harness.js"></script>'}));
 await page.route('**/api/points/me',route=>route.fulfill({json:{wallet}}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;let json:unknown={};
  if(path.endsWith('/packages'))json={network:'devnet',usdcEnabled:true,packages:Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,...p}))};
  else if(path.endsWith('/orders')){createdPackage=(route.request().postDataJSON() as {package:string}).package;json={id:'a'.repeat(64),wallet,amount:'3000'};}
  else if(path.endsWith('/prepare'))json={recipient,units:'3000000',expiresAt:new Date(Date.now()+60000).toISOString()};
  else if(path.endsWith('/payment')){confirmations++;json={wallet,amount:'3000',finalized:confirmations>1};}
  await route.fulfill({json});
 });
 await page.goto(`/plot-purchase-harness?wallet=${wallet}`);
 await page.getByRole('radio',{name:/3\.000 PLOT/}).check();
 await page.getByRole('button',{name:'Continuar con Pollar'}).click();
 expect(await page.evaluate(()=>(window as unknown as {plotRampCalls:number}).plotRampCalls)).toBe(1);
 await page.getByRole('button',{name:'Comprar puntos'}).click();
 await expect(page.getByRole('button',{name:'Revisar compra'})).toBeVisible();
 expect(createdPackage).toBe('plot-3000');
 expect(await page.evaluate(()=>(window as unknown as {plotPayments:unknown[]}).plotPayments)).toEqual([{chain:'SOLANA',destination:recipient,amount:'3000000',mint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'}]);
 await page.getByRole('button',{name:'Revisar compra'}).click();await expect(page.getByText('Compra confirmada.')).toBeVisible();expect(confirmations).toBe(2);
});

test('a changed USDC quote cannot trigger a payment',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();
 await page.route('**/plot-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-purchase-harness.js"></script>'}));
 await page.route('**/api/points/me',route=>route.fulfill({json:{wallet}}));
 await page.route('**/api/plot/v1/**',async route=>{const path=new URL(route.request().url()).pathname;
  const json=path.endsWith('/packages')?{network:'devnet',usdcEnabled:true,packages:Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,...p}))}:path.endsWith('/orders')?{id:'a'.repeat(64),wallet,amount:'1000'}:{recipient,units:'1000001',expiresAt:new Date(Date.now()+60000).toISOString()};
  await route.fulfill({json});
 });
 await page.goto(`/plot-purchase-harness?wallet=${wallet}`);await page.getByRole('radio',{name:/1\.000 PLOT/}).check();
 await page.getByRole('button',{name:'Continuar con Pollar'}).click();await page.getByRole('button',{name:'Comprar puntos'}).click();
 await expect(page.getByRole('alert')).toContainText('El precio recibido no coincide');
 expect(await page.evaluate(()=>(window as unknown as {plotPayments:unknown[]}).plotPayments)).toEqual([]);
 await expect(page.getByRole('button',{name:'Cancelar compra sin enviar'})).toBeVisible();
});
