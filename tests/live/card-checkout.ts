import type {Frame,Locator,Page} from '@playwright/test';
import {textIn,visibleIn} from './frames.js';

// Pays a Crossmint staging card checkout (embedded in Plot's "Pay by card" sheet) with the test card, without a person.
// Staging takes 4242 4242 4242 4242 with any future expiry and any CVC; nothing is charged.

/** The whole USDC package to buy: the smallest that covers `need - balance`, the largest when none does, null with enough. */
export function usdcPackage(balance:bigint,need:bigint,packages:readonly number[]):number|null{
 if(balance>=need)return null;
 const sorted=[...packages].sort((a,b)=>a-b),missing=need-balance;
 if(sorted.length===0)throw new Error('the Buy USDC panel offers no amounts');
 return sorted.find(p=>BigInt(p)*1_000_000n>=missing)??sorted[sorted.length-1]!;
}

type Field={name:string;selector:string;value:(o:{email:string})=>string;required?:true};
/** Each card field the checkout may show, the selectors that find it and what to type. */
export const CARD_FIELDS:Field[]=[
 {name:'number',required:true,value:()=>'4242424242424242',selector:'input[autocomplete="cc-number"], input[name*="cardnumber" i], input[name*="card-number" i], input[name="number"], input[id*="card-number" i], input[aria-label*="card number" i], input[placeholder*="card number" i], input[placeholder*="1234 1234" i]'},
 {name:'expiry',required:true,value:()=>'1234',selector:'input[autocomplete="cc-exp"], input[name*="expiry" i], input[name="exp-date"], input[name="exp"], input[aria-label*="expir" i], input[placeholder*="MM / YY" i], input[placeholder*="MM/YY" i]'},
 {name:'cvc',required:true,value:()=>'123',selector:'input[autocomplete="cc-csc"], input[name*="cvc" i], input[name*="cvv" i], input[name*="csc" i], input[aria-label*="security code" i], input[aria-label*="cvc" i], input[placeholder*="CVC" i], input[placeholder*="CVV" i]'},
 {name:'name',value:()=>'Plot Live',selector:'input[autocomplete="cc-name"], input[name*="cardholder" i], input[placeholder*="name on card" i], input[aria-label*="name on card" i], input[placeholder*="cardholder" i]'},
 {name:'postal',value:()=>'10001',selector:'input[autocomplete="postal-code"], input[name*="postal" i], input[name*="zip" i]'},
 {name:'email',value:o=>o.email,selector:'input[type="email"], input[autocomplete="email"]'},
];
const PAY=/^(pay|buy|purchase|complete|place order|confirm)\b/i,NOT_PAY=/apple ?pay|google ?pay|g ?pay|\bwith (card|crypto)\b|crypto/i,AMOUNT=/[$€£]|\d|usd/i;
const CARD_CHOICE=/^(card|credit card|debit card|credit or debit card|pay with card)$/i;

// Crossmint staging asks a new account to verify itself with Persona (biometric consent) before its first card payment.
// That consent is the account owner's, so the suite never answers it.
export const IDENTITY_CHECK=/^(one quick check|get verified in \d+ seconds)$/i;

/** The checkout's frames: every iframe, never Plot's own page. */
const checkoutFrames=(page:Page)=>page.frames().filter(f=>f!==page.mainFrame());

/** What the checkout shows, without values: for the failure message when it cannot be paid. */
async function inventory(page:Page):Promise<string>{
 const rows:string[]=[];
 for(const frame of checkoutFrames(page)){
  const host=(()=>{try{return new URL(frame.url()).host||'about:blank';}catch{return '?';}})();
  const fields=await frame.locator('input:visible, select:visible, button:visible').evaluateAll(els=>els.slice(0,25).map(e=>{const el=e as HTMLInputElement;return `${el.tagName.toLowerCase()}[${[...['name','autocomplete','placeholder','aria-label'].map(a=>el.getAttribute(a)),(el.textContent??'').trim().slice(0,30),el.getAttribute('type')].filter(Boolean).join('|')}]`;})).catch(()=>[]);
  rows.push(`${host}: ${fields.join(' ')||'(nothing visible)'}`);
 }
 return rows.join('; ')||'no checkout frame';
}

/** The enabled pay button of the card form: one showing the amount ("Pay $5.00") first. Never Apple Pay, Google Pay ("Buy with GPay") or a method tab ("Pay with card"). */
async function cardPayButton(frames:Frame[]):Promise<Locator|null>{
 const candidates:{button:Locator;label:string}[]=[];
 for(const frame of frames){
  const buttons=frame.getByRole('button',{name:PAY});
  for(let i=0,n=await buttons.count().catch(()=>0);i<n;i++){
   const button=buttons.nth(i);
   const label=`${await button.getAttribute('aria-label').catch(()=>'')??''} ${await button.innerText().catch(()=>'')}`;
   if(!NOT_PAY.test(label)&&await button.isVisible().catch(()=>false)&&await button.isEnabled().catch(()=>false))candidates.push({button,label});
  }
 }
 return (candidates.find(c=>AMOUNT.test(c.label))??candidates[0])?.button??null;
}

/** Bounded, so a checkout that re-renders under the click never outlasts the deadline: false lets the loop retry. */
async function typeInto(field:Locator,value:string):Promise<boolean>{
 const typed=await field.click({timeout:10_000}).then(()=>field.pressSequentially(value,{delay:40,timeout:10_000})).then(()=>true,()=>false);
 // A half-typed value would pass for a filled field on the next pass.
 if(!typed)await field.fill('',{timeout:5_000}).catch(()=>{});
 return typed;
}

/** The screenshot must not show the account email typed in the checkout. */
async function screenshotWithoutEmail(page:Page,path:string){
 for(const frame of checkoutFrames(page))await frame.locator(CARD_FIELDS.find(f=>f.name==='email')!.selector).evaluateAll(els=>els.forEach(e=>{(e as HTMLInputElement).value='';})).catch(()=>{});
 await page.screenshot({path}).catch(()=>{});
}

/**
 * Fills the test card in whichever checkout frame shows each field, taps pay once, and waits for `done` (on Plot's page).
 * On timeout it saves `screenshot` and throws listing the fields it found (names and placeholders only); Crossmint's identity check fails at once.
 */
export async function payByTestCard(page:Page,o:{done:Locator;email:string;ms:number;screenshot:string;who:string}):Promise<void>{
 const deadline=Date.now()+o.ms,filled=new Set<string>();let paid=false,paidAt=0;
 while(Date.now()<deadline){
  if(await o.done.first().isVisible().catch(()=>false))return;
  const frames:Frame[]=checkoutFrames(page);
  if(await textIn(page,IDENTITY_CHECK,frames)){
   await screenshotWithoutEmail(page,o.screenshot);
   throw new Error(`the ${o.who} card checkout asks for Crossmint's identity check (Persona), which the suite never answers: fund this account with devnet USDC from https://faucet.circle.com (Solana Devnet) before the run, or pass the check once by hand. Screenshot: ${o.screenshot}`);
  }
  // A pay tap with no USDC a minute later may have only run validation, or a field appeared late: look again.
  if(paid&&Date.now()-paidAt>60_000){paid=false;filled.clear();}
  if(!paid){
   for(const field of CARD_FIELDS){
    if(filled.has(field.name))continue;
    const input=await visibleIn(page,field.selector,frames);
    if(input&&await input.isEditable().catch(()=>false)){
     if((await input.inputValue().catch(()=>'')).trim()!==''||await typeInto(input,field.value(o)))filled.add(field.name);
    }
   }
   if(!filled.has('number')){
    for(const f of frames){
     const choice=f.getByRole('button',{name:CARD_CHOICE}).or(f.getByRole('tab',{name:CARD_CHOICE})).or(f.getByRole('radio',{name:CARD_CHOICE})).first();
     if(await choice.isVisible().catch(()=>false)){await choice.click({timeout:5_000}).catch(()=>{});break;}
    }
   }
   if(CARD_FIELDS.every(f=>!f.required||filled.has(f.name))){
    const pay=await cardPayButton(frames);
    if(pay&&await pay.click({timeout:10_000}).then(()=>true,()=>false)){paid=true;paidAt=Date.now();console.log(`[live] ${o.who}: paid the Crossmint staging checkout with the test card`);}
   }
  }
  await page.waitForTimeout(1000);
 }
 const found=await inventory(page);
 await screenshotWithoutEmail(page,o.screenshot);
 throw new Error(`the ${o.who} card checkout did not finish in ${Math.round(o.ms/1000)} s (${paid?'paid, the USDC never arrived':`filled: ${[...filled].join(', ')||'nothing'}`}). Checkout: ${found}. Screenshot: ${o.screenshot}`);
}
