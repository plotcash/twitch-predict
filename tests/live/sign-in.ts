import {expect,type Locator,type Page} from '@playwright/test';
import {textIn,visibleIn} from './frames.js';
import type {LiveRole} from './profiles.js';

// Signs a live browser in through Plot's own "Continue with Google or email" (Crossmint email code), as a person would.
// No test login: the code comes from the account's mailbox (tests/live/inbox.ts).

export const OTP_FIELD='input[autocomplete="one-time-code"], #otpInput, input[inputmode="numeric"]';
const EMAIL_FIELD='#emailInput, input[type="email"]';

/** Types `code` in Crossmint's code field. The field keeps a rejected code, so it is emptied first. */
export async function typeCode(page:Page,code:string,field:Locator|null){
 if(field){await field.fill('',{timeout:5_000}).catch(()=>{});await field.click({timeout:5_000}).catch(()=>{});}
 else for(let i=0;i<8;i++)await page.keyboard.press('Backspace');
 await page.keyboard.type(code,{delay:80});
}

/** Taps Crossmint's "Re-send code" once its countdown ends; true when tapped. */
export async function resendCode(page:Page):Promise<boolean>{
 const resend=await visibleIn(page,'button:has-text("Re-send code")');
 if(!resend||!await resend.isEnabled({timeout:2_000}).catch(()=>false))return false;
 return resend.click({timeout:5_000}).then(()=>true,()=>false);
}

export const INVALID_CODE=/Invalid code/i;
/** Crossmint's modal offers only "Continue with Google" for these, never an emailed code. Same rule as Crossmint's SDK
 * (`email.includes("@gmail.com") && !email.includes("+")`), so a @googlemail.com address still gets a code. */
export const GOOGLE_ONLY=(email:string)=>email.toLowerCase().includes('@gmail.com')&&!email.includes('+');
// The Sections nav follows Plot's session; the wallet's (Crossmint) can end on its own and only this notice tells (src/ui/plot-market-panel.tsx).
export const SESSION_ENDED='Your wallet session ended. Sign in again to bet.';
const CONNECTING='Connecting your Plot wallet…';

export type SignIn={role:LiveRole;/** Visible only when the role is signed in (Streamer console, or the Sections nav). */signedIn:Locator;
 /** The role's email, or why there is none. */email:string|{missing:string};/** Waits for the newest unused code sent since `since`. */code:(since:number)=>Promise<string>;ms?:number};

/** 'already' when both sessions are valid; otherwise signs in (or back in, after "Your wallet session ended") and returns 'signed-in'.
 * Throws on a role without email or after `ms` (5 min). */
export async function ensureSignedIn(page:Page,o:SignIn):Promise<'already'|'signed-in'>{
 const signIn=page.getByRole('region',{name:'Sign in'}),ended=page.getByText(SESSION_ENDED,{exact:true});
 const connecting=page.getByText(CONNECTING);
 // Opening Crossmint's modal hides the notice at once (Plot shows "Connecting your Plot wallet…" while Crossmint is in progress),
 // so a missing notice proves nothing: signed in means the nav, no notice, no "Connecting…" and no Crossmint email or code field.
 const isIn=async()=>await o.signedIn.first().isVisible()&&!await ended.first().isVisible()&&!await connecting.first().isVisible()
  &&!await visibleIn(page,EMAIL_FIELD)&&!await visibleIn(page,OTP_FIELD);
 await expect(o.signedIn.or(signIn).first()).toBeVisible({timeout:90_000});
 const signedOut=!await o.signedIn.first().isVisible();
 if(!signedOut){
  // The wallet loads after the nav: give it time to show either the notice or nothing.
  await page.waitForTimeout(2000);
  await connecting.first().waitFor({state:'hidden',timeout:30_000}).catch(()=>{});
  if(!await ended.first().isVisible())return 'already';
 }
 const what=signedOut?'signed out':'wallet session ended';
 if(typeof o.email!=='string')throw new Error(`${o.role} is ${what}: ${o.email.missing}`);
 if(GOOGLE_ONLY(o.email))throw new Error(`${o.role} is ${what}, and Crossmint signs a plain @gmail.com address in only with Google: give it a + alias or an already signed-in browser (PLOT_${o.role.toUpperCase()}_CDP)`);
 console.log(signedOut?`[live] ${o.role}: signed out, signing in with the account email`:`[live] ${o.role}: wallet session ended, signing in again with the account email`);
 const login=signedOut?signIn.getByRole('button',{name:'Continue with Google or email'}):page.getByRole('button',{name:'Sign in again'}).first();
 const deadline=Date.now()+(o.ms??300_000);
 let sentAt=0,typed=false,clickedAt=0,settled=false;
 while(Date.now()<deadline){
  // Twice in a row, a second apart: one frame between the modal closing and "Connecting…" showing is not a session.
  if(await isIn()){if(settled){console.log(`[live] ${o.role}: signed in`);return 'signed-in';}settled=true;await page.waitForTimeout(1000);continue;}
  settled=false;
  const email=await visibleIn(page,EMAIL_FIELD);
  if(email&&!sentAt){await email.fill(o.email);sentAt=Date.now();await email.press('Enter');}
  else if(sentAt&&!typed&&await textIn(page,'Check your email')){
   const code=await o.code(sentAt);
   await typeCode(page,code,await visibleIn(page,OTP_FIELD));typed=true;
  }else if(typed&&await textIn(page,INVALID_CODE)){
   if(await resendCode(page)){sentAt=Date.now();typed=false;}
  }else if(!email&&!sentAt&&Date.now()-clickedAt>15_000&&await login.isVisible()&&await login.isEnabled()){await login.click();clickedAt=Date.now();}
  await page.waitForTimeout(1000);
 }
 throw new Error(`${o.role}: not signed in after ${Math.round((o.ms??300_000)/1000)} s`);
}
