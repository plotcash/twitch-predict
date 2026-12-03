import {useState,type FormEvent} from 'react';
import {ArrowUpRight,Check,Sun} from 'lucide-react';
import {formatAssetAmount,parseAssetAmount} from '../../markets/amount.js';
import type {Asset} from '../../markets/provider.js';
import {AmountField} from './amount-field.js';
import {Button} from './button.js';
import {Sheet} from './sheet.js';

/**
 * USDC bounty on a market's optimistic option. The streamer collects it if that option wins.
 * Amounts are minimal units as decimal strings, like every on-chain amount in the app.
 * Nothing renders unless the server sends this object.
 */
export type MarketIncentive={outcomeId:string;amount:string;goal?:string;backers:number};
export const usdcAsset:Asset={id:'usdc',symbol:'USDC',decimals:6};

const units=(value:string|undefined)=>value===undefined?null:BigInt(value);
/** Goal progress in percent with one decimal, computed in bigint. */
export function incentiveProgress(incentive:MarketIncentive){
 const goal=units(incentive.goal);if(!goal||goal<=0n)return null;
 const tenths=BigInt(incentive.amount)*1000n/goal;
 return Number(tenths>1000n?1000n:tenths)/10;
}

/** Bounty block for a market card: amount, optional goal bar, note and the add action. Sits under the pool bar, before the options. */
export function IncentiveBar({incentive,outcomeTitle,channel,asset=usdcAsset,management=false,onAdd}:{incentive:MarketIncentive;outcomeTitle:string;channel:string;asset?:Asset;management?:boolean;onAdd?:()=>void}){
 const amount=BigInt(incentive.amount),goal=units(incentive.goal),progress=incentiveProgress(incentive);
 const reached=goal!==null&&goal>0n&&amount>=goal;const fmt=(v:bigint)=>formatAssetAmount(v,asset);
 const note=management?`Yours if ${outcomeTitle} wins · ${incentive.backers} ${incentive.backers===1?'backer':'backers'}`:amount===0n?`Be the first · goes to @${channel} if ${outcomeTitle}`:`For @${channel} if ${outcomeTitle}`;
 return <div className="phone-incentive">
  <div className="phone-incentive-row"><span className="phone-incentive-label"><Sun size={13} aria-hidden="true"/>{outcomeTitle} bounty</span><span><strong>{fmt(amount)}</strong>{goal!==null&&goal>0n?<> / {fmt(goal)}</>:null} {asset.symbol}</span></div>
  {progress!==null&&goal!==null&&<div className="phone-incentive-bar" role="img" aria-label={`${fmt(amount)} of ${fmt(goal)} ${asset.symbol}${reached?', goal reached':''}`}><span style={{width:`${progress}%`}}/></div>}
  <div className="phone-incentive-row"><span className="phone-incentive-note">{reached&&!management?<><b><Check size={12} aria-hidden="true"/>Goal reached</b> · still open to add</>:note}</span>{onAdd&&<button type="button" className="phone-incentive-add" aria-label={`Add ${asset.symbol} bounty to ${outcomeTitle}`} onClick={event=>{event.stopPropagation();onAdd();}}><span className="phone-incentive-coin" aria-hidden="true">$</span>Add</button>}</div>
 </div>;
}

/** Sheet to add a bounty to the optimistic option. Built on Sheet and AmountField; the caller does the transfer. */
export function IncentiveSheet({title,incentive,outcomeTitle,otherTitle,channel,asset=usdcAsset,balance,busy=false,onClose,onAdd}:{title:string;incentive:MarketIncentive;outcomeTitle:string;otherTitle?:string;channel:string;asset?:Asset;balance:bigint|null;busy?:boolean;onClose:()=>void;onAdd:(units:bigint)=>void}){
 const [value,setValue]=useState(''),[error,setError]=useState('');
 const parsed=parseAssetAmount(value,asset.decimals);const valid=parsed!==null&&parsed>0n;
 const fmt=(v:bigint)=>formatAssetAmount(v,asset);
 const submit=(event:FormEvent)=>{event.preventDefault();if(!valid){setError(`Enter an amount above 0 ${asset.symbol}.`);return;}if(balance!==null&&parsed>balance){setError(`You don’t have enough ${asset.symbol}.`);return;}onAdd(parsed);};
 return <Sheet label="Add bounty" title="Add bounty" className="phone-incentive-sheet" locked={busy} onClose={onClose}><form onSubmit={submit}>
  <p>{title} · goes to <span className="phone-incentive-label"><Sun size={13} aria-hidden="true"/>{outcomeTitle}</span></p>
  <AmountField asset={asset} label={`${asset.symbol} to add`} value={value} balance={balance} quick={['5','10','25']} onChange={next=>{setValue(next);setError('');}}/>
  <dl className="phone-incentive-summary">
   <div><dt>You add</dt><dd>{valid?fmt(parsed):'—'} {asset.symbol}</dd></div>
   <div><dt>If {outcomeTitle} wins</dt><dd className="phone-incentive-ink">@{channel} gets {fmt(BigInt(incentive.amount)+(valid?parsed:0n))} {asset.symbol}</dd></div>
   {otherTitle&&<div><dt>If {otherTitle} wins</dt><dd>The bounty isn’t paid to @{channel}</dd></div>}
  </dl>
  <Button type="submit" className="phone-confirm phone-incentive-confirm" loading={busy}>Add {valid?fmt(parsed):''} {asset.symbol}<ArrowUpRight size={16}/></Button>
  <small>Not a bet: you don’t win anything.</small>
  {error&&<p role="alert">{error}</p>}
 </form></Sheet>;
}

/** Bounty line on a settled market, kept apart from the personal result. */
export function IncentiveResult({incentive,outcomeTitle,channel,winnerId,asset=usdcAsset}:{incentive:MarketIncentive;outcomeTitle:string;channel:string;winnerId:string|null|undefined;asset?:Asset}){
 const amount=BigInt(incentive.amount);if(amount<=0n||!winnerId)return null;
 const paid=winnerId===incentive.outcomeId;
 return <dl className="phone-incentive-summary phone-incentive-result" data-paid={paid?'true':'false'}>
  <div><dt><span className="phone-incentive-label"><Sun size={13} aria-hidden="true"/>{outcomeTitle} bounty</span></dt><dd className={paid?'phone-incentive-ink':undefined}>{paid?<>{formatAssetAmount(amount,asset)} {asset.symbol} → @{channel}</>:<>Not paid · {outcomeTitle} lost</>}</dd></div>
  <div><dt>Backers</dt><dd>{incentive.backers}</dd></div>
 </dl>;
}
