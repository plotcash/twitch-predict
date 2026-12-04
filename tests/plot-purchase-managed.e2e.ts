import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';
import {parseIntentEvent} from '../src/analytics/events.js';
import {PLOT_PACKAGES} from '../src/plot/packages.js';

test('purchase binds the selected package to USDC and confirms mint finality on its own',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();let confirmations=0,createdPackage='';
 await page.route('**/plot-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-purchase-harness.js"></script>'}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{wallet}}));
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:'10000000'}}));
 await page.route('**/api/plot/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;let json:unknown={};
  if(path.endsWith('/packages'))json={network:'devnet',usdcEnabled:true,packages:Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,...p}))};
  else if(path.endsWith('/orders')){createdPackage=(route.request().postDataJSON() as {package:string}).package;json={id:'a'.repeat(64),wallet,amount:'3000'};}
  else if(path.endsWith('/prepare'))json={recipient,units:'3000000',expiresAt:new Date(Date.now()+60000).toISOString()};
  else if(path.endsWith('/payment')){confirmations++;json={wallet,amount:'3000',finalized:confirmations>1};}
  await route.fulfill({json});
 });
 await page.goto(`/plot-purchase-harness?wallet=${wallet}`);
 await page.getByRole('radio',{name:/3,000 PLOT/}).check();
 await page.getByRole('button',{name:'Buy 3000 PLOT · 3 USDC'}).click();
 // Not final on the first check: the app keeps confirming by itself, with no button to press.
 await expect(page.getByText('Confirming your PLOT on Solana')).toBeVisible();
 await expect(page.getByRole('button',{name:'Check purchase'})).toHaveCount(0);
 expect(createdPackage).toBe('plot-3000');
 expect(await page.evaluate(()=>(window as unknown as {plotPayments:unknown[]}).plotPayments)).toEqual([{destination:recipient,amount:'3000000',memo:`plot-order:${'a'.repeat(64)}`,mint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'}]);
 await expect(page.getByText('Purchase confirmed.')).toBeVisible({timeout:15000});expect(confirmations).toBe(2);
});

test('a changed USDC quote cannot trigger a payment',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();
 await page.route('**/plot-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-purchase-harness.js"></script>'}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{wallet}}));
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:'10000000'}}));
 await page.route('**/api/plot/v1/**',async route=>{const path=new URL(route.request().url()).pathname;
  const json=path.endsWith('/packages')?{network:'devnet',usdcEnabled:true,packages:Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,...p}))}:path.endsWith('/orders')?{id:'a'.repeat(64),wallet,amount:'1000'}:{recipient,units:'1000001',expiresAt:new Date(Date.now()+60000).toISOString()};
  await route.fulfill({json});
 });
 const events:ReturnType<typeof parseIntentEvent>[]=[];page.on('request',request=>{if(new URL(request.url()).pathname==='/api/events')events.push(parseIntentEvent(request.postDataJSON()));});
 await page.goto(`/plot-purchase-harness?wallet=${wallet}`);await page.getByRole('radio',{name:/1,000 PLOT/}).check();
 await page.getByRole('button',{name:'Buy 1000 PLOT · 1 USDC'}).click();
 await expect(page.getByRole('alert')).toContainText('The received price does not match');
 expect(await page.evaluate(()=>(window as unknown as {plotPayments:unknown[]}).plotPayments)).toEqual([]);
 await expect(page.getByRole('button',{name:'Cancel unsigned purchase'})).toBeVisible();
 expect(events.map(({event,properties})=>({event,properties}))).toEqual([{event:'purchase_started',properties:{package:'plot-1000',method:'usdc'}},{event:'action_failed',properties:{action:'purchase',stage:'prepare',code:'other'}}]);
});

test('a short wallet is sent to the Crossmint card checkout and the same purchase continues when USDC lands',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();let requested:unknown=null,balance='500000',orders=0;
 await page.setViewportSize({width:360,height:740});
 await page.route('**/plot-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-purchase-harness.js"></script>'}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{wallet}}));
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:balance}}));
 await page.route('**/api/onramp/orders',route=>{requested=route.request().postDataJSON();return route.fulfill({json:{orderId:'order-1',clientSecret:'secret',amountUsd:'5.15',amountUsdc:'4.5'}});});
 await page.route('**/api/plot/v1/**',async route=>{const path=new URL(route.request().url()).pathname;let json:unknown={};
  if(path.endsWith('/packages'))json={network:'devnet',usdcEnabled:true,packages:Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,...p}))};
  else if(path.endsWith('/orders')){orders++;json={id:'a'.repeat(64),wallet,amount:'5000'};}
  else if(path.endsWith('/prepare'))json={recipient,units:'5000000',expiresAt:new Date(Date.now()+60000).toISOString()};
  else if(path.endsWith('/payment'))json={wallet,amount:'5000',finalized:true};
  await route.fulfill({json});});
 await page.goto(`/plot-purchase-harness?wallet=${wallet}`);
 // There is no separate top-up button: Buy is the only action.
 await expect(page.getByRole('button',{name:/Add .*USDC/})).toHaveCount(0);
 await page.getByRole('radio',{name:/5,000 PLOT/}).check();
 await page.getByRole('button',{name:'Buy 5000 PLOT · 5 USDC'}).click();
 const sheet=page.getByRole('dialog',{name:'Pay by card'});
 await expect(sheet).toBeVisible();await expect(sheet.getByRole('heading',{name:'Pay 5.15 USD by card'})).toBeVisible();
 await expect(sheet).toContainText('You need 4.5 more USDC for 5000 PLOT');await expect(sheet.getByTestId('checkout')).toHaveText('Checkout order-1');
 expect(requested).toEqual({package:'plot-5000',receiptEmail:'buyer@example.com'});
 expect(orders).toBe(0);
 // The card payment lands: the purchase resumes by itself, once, for the same package.
 balance='5000000';
 await expect(page.getByText('Purchase confirmed.')).toBeVisible({timeout:15000});
 await expect(sheet).toBeHidden();
 expect(orders).toBe(1);
 expect(await page.evaluate(()=>(window as unknown as {plotPayments:{amount:string}[]}).plotPayments.map(p=>p.amount))).toEqual(['5000000']);
});

test('closing the card sheet keeps waiting and lets the viewer reopen it or stop',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58();
 await page.setViewportSize({width:320,height:640});
 await page.route('**/plot-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-purchase-harness.js"></script>'}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{wallet}}));
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:'0'}}));
 await page.route('**/api/onramp/orders',route=>route.fulfill({json:{orderId:'order-2',clientSecret:'secret',amountUsd:'1.15',amountUsdc:'1'}}));
 await page.route('**/api/plot/v1/packages',route=>route.fulfill({json:{network:'devnet',usdcEnabled:true,packages:Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,...p}))}}));
 await page.goto(`/plot-purchase-harness?wallet=${wallet}`);
 await page.getByRole('radio',{name:/1,000 PLOT/}).check();
 await page.getByRole('button',{name:'Buy 1000 PLOT · 1 USDC'}).click();
 const sheet=page.getByRole('dialog',{name:'Pay by card'});await expect(sheet).toBeVisible();
 await sheet.getByRole('button',{name:'Close'}).click();await expect(sheet).toBeHidden();
 await expect(page.getByText('Waiting for your card payment.')).toBeVisible();
 await page.getByRole('button',{name:'Continue card payment'}).click();await expect(sheet).toBeVisible();
 await sheet.getByRole('button',{name:'Close'}).click();
 await page.getByRole('button',{name:'Stop waiting'}).click();
 await expect(page.getByRole('button',{name:'Buy 1000 PLOT · 1 USDC'})).toBeEnabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
});

async function shortWallet(page:import('@playwright/test').Page,wallet:string,state:{balance:string;orders:number}){
 const bundle=await build({entryPoints:['tests/fixtures/plot-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const recipient=Keypair.generate().publicKey.toBase58();
 await page.route('**/plot-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/plot-purchase-harness.js"></script>'}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{wallet}}));
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:state.balance}}));
 await page.route('**/api/onramp/orders',route=>route.fulfill({json:{orderId:'order-3',clientSecret:'secret',amountUsd:'3.15',amountUsdc:'3'}}));
 await page.route('**/api/plot/v1/**',async route=>{const path=new URL(route.request().url()).pathname;let json:unknown={};
  if(path.endsWith('/packages'))json={network:'devnet',usdcEnabled:true,packages:Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,...p}))};
  else if(path.endsWith('/orders')){state.orders++;json={id:String(state.orders).repeat(64).slice(0,64),wallet,amount:'3000'};}
  else if(path.endsWith('/prepare'))json={recipient,units:'3000000',expiresAt:new Date(Date.now()+60000).toISOString()};
  else if(path.endsWith('/payment'))json={wallet,amount:'3000',finalized:true};
  await route.fulfill({json});});
}

test('a reload in the middle of the card payment still finishes the chosen package purchase',async({page})=>{
 const wallet=Keypair.generate().publicKey.toBase58(),state={balance:'0',orders:0};
 await page.setViewportSize({width:360,height:740});await shortWallet(page,wallet,state);
 await page.goto(`/plot-purchase-harness?wallet=${wallet}`);
 await page.getByRole('radio',{name:/3,000 PLOT/}).check();
 await page.getByRole('button',{name:'Buy 3000 PLOT · 3 USDC'}).click();
 await expect(page.getByRole('dialog',{name:'Pay by card'})).toBeVisible();
 // The viewer reloads (or comes back later) while Crossmint settles the card payment.
 await page.reload();
 await expect(page.getByText('Waiting for your card payment.')).toBeVisible();
 await expect(page.getByRole('dialog',{name:'Pay by card'})).toBeHidden();
 state.balance='3000000';
 await expect(page.getByText('Purchase confirmed.')).toBeVisible({timeout:15000});
 expect(state.orders).toBe(1);
 expect(await page.evaluate(()=>(window as unknown as {plotPayments:{amount:string}[]}).plotPayments.map(p=>p.amount))).toEqual(['3000000']);
 expect(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('plot.usdc.topup')))).toBe(false);
});

test('when the automatic continuation is rejected without sending, it retries once with a fresh order',async({page})=>{
 const wallet=Keypair.generate().publicKey.toBase58(),state={balance:'0',orders:0};
 await shortWallet(page,wallet,state);
 await page.goto(`/plot-purchase-harness?wallet=${wallet}&rejectFirst=1`);
 await page.getByRole('radio',{name:/3,000 PLOT/}).check();
 await page.getByRole('button',{name:'Buy 3000 PLOT · 3 USDC'}).click();
 await expect(page.getByRole('dialog',{name:'Pay by card'})).toBeVisible();
 state.balance='3000000';
 await expect(page.getByText('Purchase confirmed.')).toBeVisible({timeout:15000});
 expect(await page.evaluate(()=>(window as unknown as {plotRejected:number}).plotRejected)).toBe(1);
 expect(state.orders).toBe(2);
 expect(await page.evaluate(()=>(window as unknown as {plotPayments:unknown[]}).plotPayments.length)).toBe(1);
});
