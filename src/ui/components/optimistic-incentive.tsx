import {useState,type FormEvent} from 'react';
import {ArrowUpRight,Check,RotateCcw,Sun,X} from 'lucide-react';
import {formatAssetAmount,parseAssetAmount} from '../../markets/amount.js';
import type {Asset,IncentiveQuote,MarketIncentive} from '../../markets/provider.js';
import type {PlotReadMarket} from '../../plot/plot-read-client.js';
import {AmountField} from './amount-field.js';
import {Button} from './button.js';
import {Sheet} from './sheet.js';

export type {MarketIncentive} from '../../markets/provider.js';
export const usdcAsset:Asset={id:'usdc',symbol:'USDC',decimals:6};

const units=(value:string|undefined)=>value===undefined?null:BigInt(value);
/** Goal progress in percent with one decimal, computed in bigint. */
export function incentiveProgress(incentive:MarketIncentive){
 const goal=units(incentive.goal);if(!goal||goal<=0n)return null;
 const tenths=BigInt(incentive.amount)*1000n/goal;
 return Number(tenths>1000n?1000n:tenths)/10;
}

/** Bounties a market card shows, in the order of its options: those above 0, and the backable one at 0 while bounties can be added. */
export function shownIncentives(market:Pick<PlotReadMarket,'options'|'incentives'>):{incentive:MarketIncentive;label:string;backed:boolean}[]{
 const incentives=market.incentives;if(!incentives)return [];
 return market.options.flatMap(option=>{
  const incentive=incentives.options.find(entry=>entry.outcomeId===option.id),backed=incentives.backedOutcomeId===option.id;
  return incentive&&(BigInt(incentive.amount)>0n||(backed&&incentives.canAdd))?[{incentive,label:option.label??option.id,backed}]:[];
 });
}

/** Bounty block for a market card: amount, note and the add action. Sits under the pool bar, before the options. `paidBy` is the venue that pays it out. */
export function IncentiveBar({incentive,outcomeTitle,paidBy,asset=usdcAsset,management=false,onAdd}:{incentive:MarketIncentive;outcomeTitle:string;paidBy:string;asset?:Asset;management?:boolean;onAdd?:()=>void}){
 const amount=BigInt(incentive.amount),goal=units(incentive.goal),progress=incentiveProgress(incentive);
 const reached=goal!==null&&goal>0n&&amount>=goal;const fmt=(v:bigint)=>formatAssetAmount(v,asset);
 const backers=incentive.backers??0;
 const note=management?`Yours if ${outcomeTitle} wins · ${backers} ${backers===1?'backer':'backers'}`
  :amount===0n?`Be the first · paid out by ${paidBy} if ${outcomeTitle} wins · refunded otherwise`:`Paid out by ${paidBy} if ${outcomeTitle} wins · refunded otherwise`;
 return <div className="phone-incentive">
  <div className="phone-incentive-row"><span className="phone-incentive-label"><Sun size={13} aria-hidden="true"/>{outcomeTitle} bounty</span><span><strong>{fmt(amount)}</strong>{goal!==null&&goal>0n?<> / {fmt(goal)}</>:null} {asset.symbol}</span></div>
  {progress!==null&&goal!==null&&<div className="phone-incentive-bar" role="img" aria-label={`${fmt(amount)} of ${fmt(goal)} ${asset.symbol}${reached?', goal reached':''}`}><span style={{width:`${progress}%`}}/></div>}
  <div className="phone-incentive-row"><span className="phone-incentive-note">{reached&&!management?<><b><Check size={12} aria-hidden="true"/>Goal reached</b> · still open to add</>:note}</span>{onAdd&&<button type="button" className="phone-incentive-add" aria-label={`Add ${asset.symbol} bounty to ${outcomeTitle}`} onClick={event=>{event.stopPropagation();onAdd();}}><span className="phone-incentive-coin" aria-hidden="true">$</span>Add</button>}</div>
 </div>;
}

/** Why a bounty amount does not fit the venue's window or the wallet, or null. Checked before anything is prepared or signed. */
export function incentiveAlert(value:bigint,quote:IncentiveQuote,balance:bigint|null,asset:Asset=usdcAsset):string|null{
 if(value<=0n)return null;
 const min=BigInt(quote.minUnits),max=BigInt(quote.maxUnits),fmt=(v:bigint)=>`${formatAssetAmount(v,asset)} ${asset.symbol}`;
 if(value<min)return `Minimum bounty is ${fmt(min)}.`;
 if(value>max)return `Maximum bounty is ${fmt(max)}.`;
 if(balance!==null&&value>balance)return `You don’t have enough ${asset.symbol}.`;
 return null;
}

/**
 * Sheet to add a bounty to the backable option, within the window the venue reports (`quote`; null while it loads).
 * Built on Sheet and AmountField; the caller prepares and signs the transfer.
 */
export function IncentiveSheet({title,outcomeTitle,paidBy,incentive,asset=usdcAsset,balance,quote,quoteError,busy=false,onClose,onAdd}:{title:string;outcomeTitle:string;paidBy:string;incentive:MarketIncentive;asset?:Asset;balance:bigint|null;quote:IncentiveQuote|null;quoteError:string|null;busy?:boolean;onClose:()=>void;onAdd:(units:bigint)=>void}){
 const [value,setValue]=useState('');
 const parsed=parseAssetAmount(value,asset.decimals)??0n;
 const fmt=(v:bigint)=>formatAssetAmount(v,asset);
 const one=10n**BigInt(asset.decimals);
 const closed=quote?.open===false?'Bounties are closed for this market.':null;
 const alert=quoteError??closed??(quote?incentiveAlert(parsed,quote,balance,asset):null);
 const disabled=!quote||!quote.open||!!quoteError||parsed<=0n||!!alert;
 const quick=quote?['5','10','25'].filter(amount=>{const units=BigInt(amount)*one;return units>=BigInt(quote.minUnits)&&units<=BigInt(quote.maxUnits);}):[];
 const submit=(event:FormEvent)=>{event.preventDefault();if(disabled||busy)return;onAdd(parsed);};
 return <Sheet label="Add bounty" title="Add bounty" className="phone-incentive-sheet" locked={busy} onClose={onClose}><form onSubmit={submit}>
  <p>{title} · <span className="phone-incentive-label"><Sun size={13} aria-hidden="true"/>{outcomeTitle}</span></p>
  {quote&&<p className="phone-incentive-limits">Min {fmt(BigInt(quote.minUnits))} {asset.symbol} · Max {fmt(BigInt(quote.maxUnits))} {asset.symbol}</p>}
  <AmountField asset={asset} label={`${asset.symbol} to add`} value={value} balance={balance} quick={quick} cap={quote?BigInt(quote.maxUnits):undefined} onChange={setValue}/>
  <dl className="phone-incentive-summary">
   <div><dt>If {outcomeTitle} wins</dt><dd className="phone-incentive-ink">{paidBy} pays out {fmt(BigInt(incentive.amount)+parsed)} {asset.symbol}</dd></div>
   <div><dt>Otherwise</dt><dd>Refunded to your wallet</dd></div>
  </dl>
  {alert&&<p role="alert">{alert}</p>}
  <Button type="submit" className="phone-confirm phone-incentive-confirm" loading={busy} disabled={disabled}>{quote||quoteError?<>Add {parsed>0n?`${fmt(parsed)} `:''}{asset.symbol}<ArrowUpRight size={16}/></>:'Loading bounty limits…'}</Button>
  <small>Not a bet: you don’t win anything.</small>
 </form></Sheet>;
}

/** Bounty line on a settled market, kept apart from the personal result. Nothing at 0, nor before a winner unless voided. */
export function IncentiveResult({incentive,outcomeTitle,paidBy,winnerId,canceled=false,asset=usdcAsset}:{incentive:MarketIncentive;outcomeTitle:string;paidBy:string;winnerId:string|null|undefined;canceled?:boolean;asset?:Asset}){
 const amount=BigInt(incentive.amount);if(amount<=0n||(!canceled&&!winnerId))return null;
 const total=`${formatAssetAmount(amount,asset)} ${asset.symbol}`,paid=!canceled&&winnerId===incentive.outcomeId;
 const Icon=canceled?RotateCcw:paid?Check:X;
 return <dl className="phone-incentive-summary phone-incentive-result" data-paid={paid?'true':'false'}>
  <div><dt><span className="phone-incentive-label"><Sun size={13} aria-hidden="true"/>{outcomeTitle} bounty</span></dt><dd className={paid?'phone-incentive-ink':undefined}><Icon size={13} aria-hidden="true"/>{canceled?`${total} refunded to backers · market voided`:paid?`${total} paid out by ${paidBy}`:`Not paid · ${outcomeTitle} lost · ${total} refunded to backers`}</dd></div>
  {incentive.backers!==null&&<div><dt>Backers</dt><dd>{incentive.backers}</dd></div>}
 </dl>;
}
