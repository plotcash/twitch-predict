import {decimalAmount,formatAssetAmount,parseAssetAmount} from '../../markets/amount.js';
import type {Asset} from '../../markets/provider.js';

/**
 * Large amount input with quick amounts and the available balance. Amounts are decimal text, never JS numbers.
 * `cap` bounds Max; with `topUp` the balance does not limit the quick amounts and Max is the cap.
 */
export function AmountField({asset,label,value,balance,onChange,quick=['10','50','100'],cap,topUp=false}:{asset:Asset;label:string;value:string;balance:bigint|null;onChange:(value:string)=>void;quick?:string[];cap?:bigint;topUp?:boolean}){
 const top=cap===undefined?balance:topUp?cap:balance===null?null:balance<cap?balance:cap;
 const max=top?decimalAmount(top,asset.decimals):null;
 return <>
  <label className="phone-amount-big"><input inputMode={asset.decimals?'decimal':'numeric'} maxLength={50} required placeholder="0" aria-label={label} aria-describedby="phone-amount-hint" value={value} onChange={event=>onChange(event.target.value)}/><span>{asset.symbol}</span></label>
  <p id="phone-amount-hint" className="phone-amount-hint">Tap to enter an amount{balance!==null&&<> · Balance {formatAssetAmount(balance,asset)} {asset.symbol}</>}</p>
  <div className="phone-quick phone-quick-4" role="group" aria-label="Quick amounts">
   {quick.map(amount=><button key={amount} type="button" aria-pressed={value===amount} disabled={!topUp&&balance!==null&&(parseAssetAmount(amount,asset.decimals)??0n)>balance} onClick={()=>onChange(amount)}>{amount}</button>)}
   <button type="button" aria-pressed={max!==null&&value===max} disabled={max===null} onClick={()=>max!==null&&onChange(max)}>Max</button>
  </div>
 </>;
}
