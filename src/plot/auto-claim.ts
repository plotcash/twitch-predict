import {claimAvailable} from './plot-action-guards.js';
import type {PlotAccount} from './plot-account-client.js';
import type {PlotReadMarket} from './plot-read-client.js';

const FIRST_RETRY_MS=30_000,MAX_RETRY_MS=10*60_000;
export type ClaimProgress='collecting'|'retrying'|'declined';

/**
 * Decides which payout to collect next, one at a time. Kept per wallet outside the screen, so leaving the section
 * and coming back neither repeats a claim in progress nor asks again for one the wallet declined.
 */
export class AutoClaims {
 private readonly attempts=new Map<string,{count:number;retryAt:number;failed:boolean;declined:boolean}>();
 private current:string|null=null;

 get active():boolean{return this.current!==null;}

 next(account:PlotAccount|null,markets:PlotReadMarket[],now=Date.now()):string|null {
  if(this.current!==null)return null;
  return this.claimable(account,markets).find(id=>{
   const attempt=this.attempts.get(id);
   return !attempt||!attempt.declined&&now>=attempt.retryAt;
  })??null;
 }

 /**
  * `prepare` never reaches the wallet, so its failure is retried later. If the wallet was asked and nothing was sent
  * (`sent` is false), only the user can ask for it again: an automatic retry would reopen the wallet's prompt.
  */
 async collect(marketId:string,steps:{prepare:()=>Promise<unknown>;sign:()=>Promise<unknown>;sent:()=>boolean},now=Date.now()):Promise<void> {
  if(this.current!==null)return;
  const count=(this.attempts.get(marketId)?.count??0)+1;
  const attempt={count,retryAt:now+Math.min(MAX_RETRY_MS,FIRST_RETRY_MS*2**(count-1)),failed:false,declined:false};
  this.attempts.set(marketId,attempt);this.current=marketId;
  try{
   try{await steps.prepare();}catch{attempt.failed=true;return;}
   try{await steps.sign();}catch{attempt.declined=!steps.sent();}
  }finally{this.current=null;}
 }

 progress(marketId:string):ClaimProgress {
  const attempt=this.attempts.get(marketId);
  // Once sent it stays `collecting` until the account shows it as claimed.
  return attempt?.declined?'declined':attempt?.failed?'retrying':'collecting';
 }

 /** A declined payout that can still be collected. */
 declined(account:PlotAccount|null,markets:PlotReadMarket[]):boolean {
  return this.claimable(account,markets).some(id=>this.attempts.get(id)?.declined);
 }

 retryDeclined():void {for(const [id,attempt] of this.attempts)if(attempt.declined)this.attempts.delete(id);}

 private claimable(account:PlotAccount|null,markets:PlotReadMarket[]):string[] {
  return (account?.positions??[]).filter(p=>{const market=markets.find(m=>m.id===p.marketId);return !!market&&claimAvailable(account,market);}).map(p=>p.marketId);
 }
}
