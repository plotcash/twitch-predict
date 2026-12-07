import {test,expect,type Page} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';

async function open(page:Page,query:string){
 const bundle=await build({entryPoints:['tests/fixtures/usdc-purchase-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 await page.route('**/usdc-purchase-harness.js',route=>route.fulfill({status:200,contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/usdc-purchase-harness?*',route=>route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/usdc-purchase-harness.js"></script>'}));
 await page.goto(`/usdc-purchase-harness?${query}`);
}

for(const width of [360,320])test(`with Byte the Balance tab buys USDC by card and shows it when it lands (${width} px)`,async({page})=>{
 const wallet=Keypair.generate().publicKey.toBase58();let balance='2500000',requested:unknown=null,orders=0;
 await page.setViewportSize({width,height:700});
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:balance}}));
 await page.route('**/api/onramp/usdc',route=>{orders++;requested=route.request().postDataJSON();return route.fulfill({json:{orderId:'order-1',clientSecret:'secret',amountUsd:'10.45',amountUsdc:'10'}});});
 await open(page,`wallet=${wallet}&email=buyer@example.com`);
 await expect(page.getByRole('heading',{name:'Your USDC'})).toBeVisible();
 // The header already shows the balance; the purchase box does not repeat it or explain Crossmint.
 await expect(page.getByText(/^Balance\b|Crossmint charges/)).toHaveCount(0);
 // No PLOT points here: the purchase is USDC.
 await expect(page.getByText(/\bPLOT\b|points/)).toHaveCount(0);
 await expect(page.getByRole('radio',{name:'10 USDC'})).toBeChecked();
 const buy=page.getByRole('button',{name:'Buy 10 USDC by card'});
 await buy.click();
 const sheet=page.getByRole('dialog',{name:'Pay by card'});
 await expect(sheet.getByRole('heading',{name:'Pay 10.45 USD by card'})).toBeVisible();
 await expect(sheet.getByTestId('checkout')).toHaveText('Checkout order-1');
 expect(requested).toEqual({units:'10000000',receiptEmail:'buyer@example.com'});
 // Closing the checkout keeps waiting; it can be reopened.
 await sheet.getByRole('button',{name:/close/i}).click();
 await expect(page.getByRole('status').filter({hasText:'Waiting for your 10 USDC'})).toBeVisible();
 await page.getByRole('button',{name:'Open card payment'}).click();
 await expect(sheet).toBeVisible();
 balance='12500000';
 await expect(page.getByRole('status').filter({hasText:'Your 10 USDC arrived.'})).toBeVisible({timeout:15000});
 await expect(sheet).toBeHidden();
 expect(orders).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('without an email sign-in the USDC card purchase is disabled and says why',async({page})=>{
 const wallet=Keypair.generate().publicKey.toBase58();
 await page.setViewportSize({width:360,height:700});
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:'0'}}));
 await open(page,`wallet=${wallet}`);
 await expect(page.getByText('Buying USDC by card needs a Google or email sign-in.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Buy 10 USDC by card'})).toBeDisabled();
});

test('with Byte as the current provider /app shows the USDC balance in the header and the USDC purchase in Balance',async({page})=>{
 await page.setViewportSize({width:360,height:740});
 const wallet='11111111111111111111111111111111',accountPaths:string[]=[];
 await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'viewer',name:'Viewer',wallet,streamerChannels:[]}}));
 await page.route('**/api/plot/v1/config',route=>route.fulfill({json:{
  id:'solana-devnet',network:'devnet',execution:'solana',asset:{id:'plot-mint',symbol:'PLOT',decimals:0},program:wallet,mint:wallet,
  current:{id:'byte-usdc-devnet',asset:{id:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',symbol:'USDC',decimals:6}},
 }}));
 await page.route('**/api/plot/v1/account*',route=>{const url=new URL(route.request().url());accountPaths.push(url.pathname+url.search);
  return route.fulfill({json:url.searchParams.get('providerId')==='byte-usdc-devnet'?{wallet,balance:'7250000',readStatus:'finalized',positions:[]}:{wallet,balance:'900',readStatus:'finalized',positions:[]}});});
 await page.route('**/api/managed-wallet/usdc-balance',route=>route.fulfill({json:{units:'7250000'}}));
 await page.goto('/app#balance');
 await expect(page.locator('#own-balance')).toHaveText('7.25 USDC');
 expect(accountPaths).toContain('/api/plot/v1/account?providerId=byte-usdc-devnet');
 await expect(page.getByRole('heading',{name:'Your USDC'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Buy points'})).toHaveCount(0);
 await expect(page.getByRole('radio',{name:/PLOT/})).toHaveCount(0);
 const buy=page.getByRole('button',{name:'Buy 10 USDC by card'});
 expect((await buy.boundingBox())!.height).toBeGreaterThanOrEqual(44);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
