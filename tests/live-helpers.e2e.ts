import {test,expect,type Page} from '@playwright/test';
import {existsSync} from 'node:fs';
import {GOOGLE_ONLY,ensureSignedIn,readyToBet} from './live/sign-in.js';
import {payByTestCard} from './live/card-checkout.js';

// The live suite's sign-in and card checkout helpers against stand-in pages shaped like Plot's sign-in with
// Crossmint's email-code modal and Crossmint's embedded checkout (card fields in a nested iframe), at 360 px.
// No network: the live suite drives the real ones on plot.cash.

const signInPage=`<main>
 <section aria-label="Sign in" id="signin"><h2>Your account</h2><button type="button" id="login">Continue with Google or email</button></section>
 <nav aria-label="Sections" id="nav" hidden><button>My bets</button></nav>
 <div role="dialog" id="modal" hidden>
  <form id="emailForm"><label for="emailInput">Email</label><input id="emailInput" type="email" placeholder="your@email.com"></form>
  <div id="otp" hidden><p>Check your email</p><input autocomplete="one-time-code" inputmode="numeric" maxlength="6" id="code"><p id="error" hidden>Invalid code. Please try again.</p><button type="button" id="resend">Re-send code</button></div>
 </div>
</main>
<script>
 const $=id=>document.getElementById(id);let sent=0;window.sentTo=[];
 $('login').onclick=()=>{$('modal').hidden=false;};
 $('emailForm').onsubmit=e=>{e.preventDefault();window.sentTo.push($('emailInput').value);sent++;$('emailForm').hidden=true;$('otp').hidden=false;};
 // Like Crossmint's input-otp: a rejected code stays in the field, also after a resend.
 $('resend').onclick=()=>{sent++;$('error').hidden=true;};
 $('code').oninput=()=>{const v=$('code').value;if(v.length<6)return;
  if(v===(sent>1?'222222':'111111')){$('modal').hidden=true;$('signin').hidden=true;$('nav').hidden=false;}
  else $('error').hidden=false;};
</script>`;

// Single quotes only: this page sits in a srcdoc inside another srcdoc.
const cardFrame=`<form id='card'><label>Card number<input autocomplete='cc-number' placeholder='1234 1234 1234 1234'></label>
 <label>Expiry<input autocomplete='cc-exp' placeholder='MM / YY'></label><label>CVC<input autocomplete='cc-csc' placeholder='CVC'></label></form>`;
const checkoutFrame=(cardFields:boolean)=>`<div><button type="button" id="choose">Card</button><button type="button">Google Pay</button><button type="button" id="gpay" hidden onclick="parent.postMessage({wallet:true},'*')">Buy with GPay</button><button type="button" id="crypto" hidden onclick="parent.postMessage({wallet:true},'*')">Pay with crypto</button><button type="button" id="other" hidden onclick="parent.postMessage({wallet:true},'*')">Pay later</button>
 <div id="fields" hidden><iframe title="Secure card fields" srcdoc="${cardFields?cardFrame:'<p>Unavailable</p>'}"></iframe>
 <label>Email<input type="email" id="email"></label><button type="button" id="pay">Pay $5.00</button></div></div>
<script>
 document.getElementById('choose').onclick=()=>{document.getElementById('fields').hidden=false;for(const id of ['gpay','crypto','other'])document.getElementById(id).hidden=false;};
 document.getElementById('pay').onclick=()=>{
  const inputs=[...document.querySelector('iframe').contentDocument.querySelectorAll('input')].map(i=>i.value);
  parent.postMessage({paid:inputs,email:document.getElementById('email').value},'*');
 };
</script>`;
const checkoutPage=(cardFields=true)=>`<section aria-label="Your USDC"><h2>Buy USDC</h2><p role="status" id="status"></p>
 <div role="dialog" aria-label="Pay by card"><iframe title="Crossmint checkout" style="width:100%;height:420px" srcdoc="${checkoutFrame(cardFields).replace(/"/g,'&quot;')}"></iframe></div></section>
<script>window.paid=null;addEventListener('message',e=>{if(e.data.wallet){window.wallet=true;return;}window.paid=e.data;setTimeout(()=>{document.getElementById('status').textContent='Your 5 USDC arrived.';},300);});</script>`;

async function open(page:Page,html:string){await page.setViewportSize({width:360,height:740});await page.setContent(html);}

test('a signed-out role signs in with its email and the emailed code, retrying a stale code',async({page})=>{
 await open(page,signInPage);
 const asked:number[]=[];
 const codes=['999999','222222'];
 const result=await ensureSignedIn(page,{role:'counter',signedIn:page.getByRole('navigation',{name:'Sections'}),email:'live+counter@example.com',code:async since=>{asked.push(since);return codes.shift()!;},ms:30_000});
 expect(result).toBe('signed-in');
 expect(await page.evaluate(()=>(window as unknown as {sentTo:string[]}).sentTo)).toEqual(['live+counter@example.com']);
 expect(asked).toHaveLength(2);expect(asked[1]!).toBeGreaterThan(asked[0]!);
 await page.screenshot({path:test.info().outputPath('signed-in-360.png')});
});

// Plot's session is valid (the Sections nav shows) but Crossmint's ended: the wallet notice appears once the wallet loads.
const sessionEndedPage=signInPage.replace('id="signin"','id="signin" hidden').replace('id="nav" hidden','id="nav"')
 .replace('<div role="dialog" id="modal" hidden>','<div id="wallet"><p role="status" id="connecting">Connecting your Plot wallet…</p><div class="phone-wallet-notice" id="ended" hidden><p role="status">Your wallet session ended. Sign in again to bet.</p><button type="button" id="again">Sign in again</button></div></div>\n <article class="phone-market"><button type="button" class="phone-outcome" id="yes" disabled>Sí</button></article>\n <div role="dialog" id="modal" hidden>')
 // Like the app: opening Crossmint's modal swaps the notice for "Connecting…" at once, and the wallet is ready a moment after the code.
 .replace("$('login').onclick=","setTimeout(()=>{$('connecting').hidden=true;$('ended').hidden=false;},2500);$('again').onclick=()=>{$('ended').hidden=true;$('connecting').hidden=false;$('modal').hidden=false;};\n $('login').onclick=")
 .replace("$('nav').hidden=false;}","$('nav').hidden=false;setTimeout(()=>{$('connecting').hidden=true;$('yes').disabled=false;},1500);}");

test('an ended wallet session behind a valid Plot session signs in again with the emailed code',async({page})=>{
 await open(page,sessionEndedPage);
 await expect(page.getByRole('navigation',{name:'Sections'})).toBeVisible();
 const result=await ensureSignedIn(page,{role:'counter',signedIn:page.getByRole('navigation',{name:'Sections'}),email:'live+counter@example.com',code:async()=>'111111',ms:30_000});
 expect(result).toBe('signed-in');
 expect(await page.evaluate(()=>(window as unknown as {sentTo:string[]}).sentTo)).toEqual(['live+counter@example.com']);
 await expect(page.getByText('Your wallet session ended. Sign in again to bet.')).toBeHidden();
 await expect(page.getByText('Connecting your Plot wallet…'),'the wallet is ready, not still connecting').toBeHidden({timeout:0});
 await expect(page.locator('#modal'),"Crossmint's modal is closed").toBeHidden({timeout:0});
 expect(await ensureSignedIn(page,{role:'counter',signedIn:page.getByRole('navigation',{name:'Sections'}),email:'live+counter@example.com',code:async()=>{throw new Error('no code expected');}})).toBe('already');
});

// The markets panel as the app draws it (plot-market-panel.tsx, managed-wallet-provider.tsx, crossmint-runtime.tsx): "Loading markets…" until
// its snapshot arrives, then the wallet notice only once the panel knows the wallet, and every bet button disabled while read-only.
// `restore`: a stored Crossmint session that no longer refreshes ("Connecting…", then the notice); otherwise the notice right away.
const marketsPanel=(o:{restore:boolean;snapshotAt:number})=>`<main>
 <nav aria-label="Sections"><button>My bets</button></nav><section id="panel"></section>
 <div role="dialog" id="cm" hidden><form id="ef"><label for="emailInput">Email</label><input id="emailInput" type="email"></form>
  <div id="otpView" hidden><p>Check your email</p><input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></div></div>
</main>
<script>
 const o=${JSON.stringify(o)},$=id=>document.getElementById(id);window.sentTo=[];
 let snapshot=false,status=o.restore?'loading':'logged-out';
 function render(){
  if(!snapshot){$('panel').innerHTML='<p role="status">Loading markets…</p>';return;}
  const ro=status!=='ready';
  const notice=!ro?'':status==='logged-out'?'<div class="phone-wallet-notice"><p role="status">Your wallet session ended. Sign in again to bet.</p><button type="button" id="again">Sign in again</button></div>'
   :'<p role="status" class="phone-busy"><span>Connecting your Plot wallet…</span></p>';
  $('panel').innerHTML=notice+'<article class="phone-market"><h3>Live byte market</h3><button type="button" class="phone-outcome" '+(ro?'disabled':'')+'>Sí</button><button type="button" class="phone-outcome" '+(ro?'disabled':'')+'>No</button></article>';
  const again=$('again');if(again)again.onclick=()=>{$('cm').hidden=false;status='logging-in';render();};
 }
 const set=v=>{status=v;render();};
 $('ef').onsubmit=e=>{e.preventDefault();window.sentTo.push($('emailInput').value);$('ef').hidden=true;$('otpView').hidden=false;};
 $('otp').oninput=()=>{if($('otp').value!=='111111')return;$('cm').hidden=true;set('creating-wallet');setTimeout(()=>set('ready'),1500);};
 render();setTimeout(()=>{snapshot=true;render();},o.snapshotAt);
 if(o.restore)setTimeout(()=>set('logged-out'),o.snapshotAt+800);
</script>`;
const counterSignIn=(page:Page)=>({role:'counter' as const,signedIn:page.getByRole('navigation',{name:'Sections'}),email:'live+counter@example.com',code:async()=>'111111',ms:60_000});

test('before a bet, an ended wallet session keeps Sí disabled: the session is renewed first, then Sí enables',async({page})=>{
 await open(page,marketsPanel({restore:true,snapshotAt:800}));
 const yes=page.locator('.phone-market').getByRole('button',{name:'Sí'});
 await expect(page.getByText('Your wallet session ended. Sign in again to bet.')).toBeVisible({timeout:10_000});
 await expect(yes).toBeDisabled();
 await readyToBet(page,yes,()=>ensureSignedIn(page,counterSignIn(page)),{reload:false,ms:30_000});
 await expect(yes).toBeEnabled({timeout:0});
 expect(await page.evaluate(()=>(window as unknown as {sentTo:string[]}).sentTo)).toEqual(['live+counter@example.com']);
});

test('a slow markets panel does not pass an ended wallet session for a valid one',async({page})=>{
 await open(page,marketsPanel({restore:false,snapshotAt:3500}));
 expect(await ensureSignedIn(page,counterSignIn(page))).toBe('signed-in');
 expect(await page.evaluate(()=>(window as unknown as {sentTo:string[]}).sentTo)).toEqual(['live+counter@example.com']);
 await expect(page.locator('.phone-market').getByRole('button',{name:'Sí'})).toBeEnabled({timeout:0});
});

test('a plain Gmail address fails at once: Crossmint only offers Google for it',async({page})=>{
 expect(GOOGLE_ONLY('Live@GMail.com')).toBe(true);expect(GOOGLE_ONLY('live@googlemail.com')).toBe(false);expect(GOOGLE_ONLY('live+viewer@gmail.com')).toBe(false);expect(GOOGLE_ONLY('live@example.com')).toBe(false);
 await open(page,signInPage);
 await expect(ensureSignedIn(page,{role:'streamer',signedIn:page.getByRole('region',{name:'Streamer console'}),email:'live@gmail.com',code:async()=>'000000'}))
  .rejects.toThrow('streamer is signed out, and Crossmint signs a plain @gmail.com address in only with Google: give it a + alias or an already signed-in browser (PLOT_STREAMER_CDP)');
 expect(await page.evaluate(()=>(window as unknown as {sentTo:string[]}).sentTo)).toEqual([]);
});

test('a valid session is left alone, and a role without an email fails saying what to set',async({page})=>{
 await open(page,signInPage.replace('id="signin"','id="signin" hidden').replace('id="nav" hidden','id="nav"').replace('<main>','<main><div class="phone-empty" role="status">No markets right now.</div>'));
 expect(await ensureSignedIn(page,{role:'viewer',signedIn:page.getByRole('navigation',{name:'Sections'}),email:{missing:'x'},code:async()=>{throw new Error('no code expected');}})).toBe('already');
 await open(page,signInPage);
 await expect(ensureSignedIn(page,{role:'streamer',signedIn:page.getByRole('region',{name:'Streamer console'}),email:{missing:'/home/live/.plot-live/accounts.json has no emails.streamer'},code:async()=>'000000'}))
  .rejects.toThrow('streamer is signed out: /home/live/.plot-live/accounts.json has no emails.streamer');
});

test('the card checkout is paid with the staging test card in its nested iframe',async({page})=>{
 await open(page,checkoutPage());
 await payByTestCard(page,{done:page.getByText('Your 5 USDC arrived.'),email:'live+viewer@example.com',ms:30_000,screenshot:test.info().outputPath('checkout.png'),who:'viewer'});
 expect(await page.evaluate(()=>(window as unknown as {paid:unknown}).paid)).toEqual({paid:['4242424242424242','1234','123'],email:'live+viewer@example.com'});
 expect(await page.evaluate(()=>(window as unknown as {wallet?:true}).wallet)).toBeUndefined();
});

test('a checkout without card fields fails listing what it shows, with a screenshot',async({page})=>{
 await open(page,checkoutPage(false));
 const screenshot=test.info().outputPath('checkout-failed.png');
 await expect(payByTestCard(page,{done:page.getByText('Your 5 USDC arrived.'),email:'live+viewer@example.com',ms:4_000,screenshot,who:'counterparty'}))
  .rejects.toThrow(/^the counterparty card checkout did not finish in 4 s \(filled: email\)\. Checkout: .*button\[Google Pay\|button\].*Screenshot: /);
 expect(existsSync(screenshot)).toBe(true);
 const checkout=page.frameLocator('iframe[title="Crossmint checkout"]');
 await expect(checkout.locator('#email'),'the screenshot shows no email').toHaveValue('');
});

test('a checkout that asks for the identity check fails at once, pointing to the faucet',async({page})=>{
 const identityCheck=`<h2>One quick check</h2><p>Get verified in 60 seconds</p><label>Country of Residence<button type='button'>Argentina</button></label><button type='submit'>Next</button><label>Email<input type='email' id='email' value='live+viewer@example.com'></label>`;
 await open(page,`<section aria-label="Your USDC"><div role="dialog" aria-label="Pay by card"><iframe title="Crossmint checkout" style="width:100%;height:420px" srcdoc="${identityCheck}"></iframe></div></section>`);
 const screenshot=test.info().outputPath('checkout-identity.png'),started=Date.now();
 await expect(payByTestCard(page,{done:page.getByText('Your 5 USDC arrived.'),email:'live+viewer@example.com',ms:60_000,screenshot,who:'viewer'}))
  .rejects.toThrow(/^the viewer card checkout asks for Crossmint's identity check \(Persona\), which the suite never answers: fund this account with devnet USDC from https:\/\/faucet\.circle\.com/);
 expect(Date.now()-started).toBeLessThan(15_000);
 expect(existsSync(screenshot)).toBe(true);
 await expect(page.frameLocator('iframe[title="Crossmint checkout"]').locator('#email'),'the screenshot shows no email').toHaveValue('');
});
