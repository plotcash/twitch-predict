import {useState} from 'react';
import type {PlotReadMarket} from '../../plot/plot-read-client.js';
import {plotEstimate} from '../../plot/plot-estimate.js';
import {formatAssetAmount,parseAssetAmount} from '../../markets/amount.js';
import type {Asset} from '../../markets/provider.js';
import {AmountField} from './amount-field.js';
import {Button} from './button.js';
import {Sheet} from './sheet.js';

/** Amount and consequences of one bet. `stake` is what the viewer already has on this option. */
export function BetSheet({market,optionId,asset,balance,stake,busy,blocked,onClose,onConfirm}:{market:PlotReadMarket;optionId:string;asset:Asset;balance:bigint|null;stake:bigint;busy:boolean;blocked:boolean;onClose:()=>void;onConfirm:(amount:string)=>void}){
 const [amount,setAmount]=useState('');
 const format=(value:bigint)=>`${formatAssetAmount(value,asset)} ${asset.symbol}`;
 const index=market.options.findIndex(option=>option.id===optionId),label=market.options[index]?.label??optionId;
 const tone=index===0?'positive':'negative';
 const value=parseAssetAmount(amount,asset.decimals)??0n,overBalance=balance!==null&&value>balance;
 const estimate=value>0n&&!overBalance?plotEstimate(market,optionId,value.toString(),stake.toString()):null;
 const net=estimate?BigInt(estimate.net):0n;
 const feePct=market.treasuryBps!==null&&market.streamerBps!==null?(market.treasuryBps+market.streamerBps)/100:null;
 const disabled=blocked||balance===null||value<1n||overBalance;
 return <Sheet label="Confirm bet" title="Your bet" tone={tone} locked={busy} onClose={onClose}><form onSubmit={event=>{event.preventDefault();if(!disabled&&!busy)onConfirm(value.toString());}}>
  <p>{market.title&&<>{market.title} · </>}<strong className="phone-bet-choice">{label}</strong></p>
  <AmountField asset={asset} label={`${asset.symbol} to bet`} value={amount} balance={balance} onChange={setAmount}/>
  {estimate&&<div className="phone-bet-estimate" aria-live="polite">
   <div><span>Your bet</span><b>{format(value)}{stake>0n&&<small> · position {format(stake+value)}</small>}</b></div>
   {estimate.refund?<>
    <div><span>If nobody bets against you</span><b>{format(BigInt(estimate.payout))} back</b></div>
    <small>Only {label} has bets so far. If it stays that way, the market is canceled and you get a full refund with no fees. Otherwise you can win from the other side, or lose your bet.</small>
   </>:<>
    <div><span>If {label} wins, you get</span><b className="phone-estimate-win">{format(BigInt(estimate.payout))} <small>({net>=0n?'+':'−'}{formatAssetAmount(net<0n?-net:net,asset)} net)</small></b></div>
    <div><span>If {label} loses</span><b className="phone-estimate-loss">−{format(stake+value)}</b></div>
    <small>Estimate from the current pool{feePct!==null?`, after ${feePct}% fees`:''}. It changes as others bet.</small>
   </>}
  </div>}
  {overBalance&&<p role="alert">Exceeds your balance of {format(balance)}.</p>}
  <Button type="submit" className="phone-confirm" tone={tone} loading={busy} disabled={disabled}><span>Confirm bet</span>{value>0n&&!overBalance&&<span>{format(value)}</span>}</Button>
 </form></Sheet>;
}
