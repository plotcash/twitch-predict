/** Structural subset of a Playwright Locator, so the unit tests can pass fakes. */
export type Probe={count():Promise<number>;first():{innerText():Promise<string>}};
export type BetOutcome='placed'|'waiting'|`failed: ${string}`;
/** An error in the bet sheet, or the panel error shown above the feed (Active and My bets). */
export const BET_FAILURE='dialog[open] [role="alert"], .phone-error[role="alert"]';
/** The stake label the card shows once the bet is confirmed, e.g. "you bet 1,000 PLOT". */
export const stakeLabel=(amount:string)=>`you bet ${Number(amount).toLocaleString('en-US')} PLOT`;

/** An error always wins: a visible alert means the bet failed even if the card also shows a stake. */
export async function betOutcome(failure:Probe,placed:Pick<Probe,'count'>):Promise<BetOutcome>{
  if(await failure.count()>0)return `failed: ${(await failure.first().innerText()).trim()}`;
  return await placed.count()>0?'placed':'waiting';
}

/** Throws `bet failed: <alert>` or `bet not confirmed after <s> s: the card never showed "<label>" and no error appeared`. */
export function assertPlaced(outcome:BetOutcome,label:string,timeoutSeconds:number):void{
  if(outcome==='placed')return;
  if(outcome==='waiting')throw new Error(`bet not confirmed after ${timeoutSeconds} s: the card never showed "${label}" and no error appeared`);
  throw new Error(`bet ${outcome}`);
}

const CROSSMINT_TRANSACTIONS=/crossmint.*\/transactions(\/|$|\?)/;
/** For a Crossmint …/transactions response with status ≥ 400: `crossmint <status> <body>` on one line, body cut to 500 chars. Otherwise null; the body is read only then. */
export async function crossmintFailure(url:string,status:number,body:()=>Promise<string>):Promise<string|null>{
  if(status<400||!CROSSMINT_TRANSACTIONS.test(url))return null;
  const text=await body().catch(()=>'');
  return `crossmint ${status} ${text.replace(/\s+/g,' ').slice(0,500)}`;
}
