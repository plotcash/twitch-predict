import {formatAssetAmount} from '../../src/markets/amount.js';

// Pure reads of what the deployed app already returns, and USDC arithmetic for the Byte flow. No Playwright here.
export const USDC={id:'usdc',symbol:'USDC',decimals:6} as const;
export type LiveMarket={id:string;title:string|null;providerId:string|null;chainStatus:string|null;closesAt:string|null;
  options:{id:string;label:string|null;stake:string|null;optionIndex:number|null}[];
  venue:{account:string}|null;
  incentives:{canAdd:boolean;backedOutcomeId:string|null;options:{outcomeId:string;amount:string}[]}|null};

type Raw=Record<string,unknown>;
const record=(v:unknown):v is Raw=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const str=(v:unknown)=>typeof v==='string'?v:null;

/** `{markets:[…]}` → valid markets; tolerates extra fields; drops entries without `id` or `options`; an invalid body → []. */
export function parseMarkets(body:unknown):LiveMarket[]{
  if(!record(body)||!Array.isArray(body.markets))return [];
  return body.markets.flatMap((m):LiveMarket[]=>{
    if(!record(m)||typeof m.id!=='string'||!Array.isArray(m.options))return [];
    const options=m.options.flatMap(o=>record(o)&&typeof o.id==='string'?[{id:o.id,label:str(o.label),stake:str(o.stake),optionIndex:typeof o.optionIndex==='number'?o.optionIndex:null}]:[]);
    const venue=record(m.venue)&&typeof m.venue.account==='string'?{account:m.venue.account}:null;
    const i=m.incentives;
    const incentives=record(i)?{canAdd:i.canAdd===true,backedOutcomeId:str(i.backedOutcomeId),
      options:(Array.isArray(i.options)?i.options:[]).flatMap(o=>record(o)&&typeof o.outcomeId==='string'&&typeof o.amount==='string'?[{outcomeId:o.outcomeId,amount:o.amount}]:[])}:null;
    return [{id:m.id,title:str(m.title),providerId:str(m.providerId),chainStatus:str(m.chainStatus),closesAt:str(m.closesAt),options,venue,incentives}];
  });
}

/** null when the market comes from the wanted provider (a null providerId counts as 'solana-devnet'); otherwise the skip message. */
export function providerSkip(m:LiveMarket,want:'byte-usdc-devnet'|'solana-devnet'):string|null{
  const provider=m.providerId??'solana-devnet';
  if(provider===want)return null;
  return want==='byte-usdc-devnet'
    ?`Byte flow skipped: plot.cash created a ${provider} market (PLOT_MARKET_PROVIDER is not byte-usdc-devnet)`
    :`PLOT flow skipped: plot.cash created a ${provider} market; run byte-live instead`;
}

/** "1" → 1000000n, "0.25" → 250000n (decimals 6). Throws on more decimals or a non-number. */
export function units(decimal:string,decimals:number):bigint{
  const match=/^(\d+)(?:\.(\d+))?$/.exec(decimal);
  if(!match||(match[2]?.length??0)>decimals)throw new Error(`"${decimal}" is not an amount with up to ${decimals} decimals`);
  return BigInt(match[1]+(match[2]??'').padEnd(decimals,'0'));
}

const usdcAmount=(text:string)=>units(text.replace(/,/g,''),USDC.decimals);
const usdc=(value:bigint)=>`${formatAssetAmount(value,USDC)} USDC`;

/** "+0.8 USDC" | "-1 USDC" | "−1 USDC" (U+2212) | "1,000.5 USDC" | "0 USDC" → signed units. Throws if it does not end in USDC. */
export function parseUsdc(text:string):bigint{
  const match=/^([+\-−]?)\s*(\d[\d,]*(?:\.\d+)?)\s*USDC$/.exec(text.trim());
  if(!match)throw new Error(`"${text.trim()}" is not a USDC amount`);
  const value=usdcAmount(match[2]);
  return match[1]==='-'||match[1]==='−'?-value:value;
}

/** "you bet 1 USDC", "you bet 0.25 USDC" (same format as the card: formatAssetAmount). */
export function usdcStakeLabel(amount:string):string{
  return `you bet ${formatAssetAmount(units(amount,USDC.decimals),USDC)} USDC`;
}

/** `.phone-incentive-limits` text "Min 0.5 USDC · Max 25 USDC" → {min,max} in units. Throws if it does not match. */
export function parseLimits(text:string):{min:bigint;max:bigint}{
  const match=/Min\s+(\d[\d,]*(?:\.\d+)?)\s+USDC\s*·\s*Max\s+(\d[\d,]*(?:\.\d+)?)\s+USDC/.exec(text);
  if(!match)throw new Error(`could not read the bounty limits from "${text.trim()}"`);
  return {min:usdcAmount(match[1]),max:usdcAmount(match[2])};
}

/** The `Pay by card` sheet's "You need 1.5 more USDC for this bet. …" → the USDC units the top-up delivers. Throws if it does not match. */
export function topUpUnits(text:string):bigint{
  const match=/You need\s+(\d[\d,]*(?:\.\d+)?)\s+more USDC/.exec(text);
  if(!match)throw new Error(`could not read the top-up amount from "${text.trim()}"`);
  return usdcAmount(match[1]);
}

/** The option's bounty total (0n without an entry). */
export function bountyOf(m:LiveMarket,outcomeId:string):bigint{
  const entry=m.incentives?.options.find(o=>o.outcomeId===outcomeId);
  return entry?BigInt(entry.amount):0n;
}

/** Stake of the option with that label (0n if null or missing). */
export function stakeOf(m:LiveMarket,label:string):bigint{
  const stake=m.options.find(o=>o.label===label)?.stake;
  return stake?BigInt(stake):0n;
}

/** ms until closesAt − marginMs (0 once past or without closesAt). */
export function msUntilClose(m:LiveMarket,now:number,marginMs:number):number{
  const closes=m.closesAt?Date.parse(m.closesAt):NaN;
  return Number.isNaN(closes)?0:Math.max(0,closes-marginMs-now);
}

/** Checks the winning receipt: stake === expected, net === payout − stake, net > 0. null or the error message. */
export function winReceiptError(r:{stake:bigint;payout:bigint;net:bigint},expectedStake:bigint):string|null{
  if(r.stake!==expectedStake)return `Your bet shows ${usdc(r.stake)}, expected ${usdc(expectedStake)}`;
  if(r.net!==r.payout-r.stake)return `Net shows ${usdc(r.net)}, but Total payout − Your bet is ${usdc(r.payout-r.stake)}`;
  if(r.net<=0n)return `Net must be positive for the winning bet, got ${usdc(r.net)}`;
  return null;
}

/** null if equal; otherwise `USDC balance did not return: expected {a} USDC, got {b} USDC ({±d} USDC)`. */
export function balanceError(before:bigint,after:bigint):string|null{
  if(before===after)return null;
  const diff=after-before;
  return `USDC balance did not return: expected ${usdc(before)}, got ${usdc(after)} (${diff>0n?'+':''}${usdc(diff)})`;
}
