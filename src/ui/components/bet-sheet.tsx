import {useEffect,useState} from 'react';
import type {PlotReadMarket,PlotVenue} from '../../plot/plot-read-client.js';
import {plotEstimate} from '../../plot/plot-estimate.js';
import {formatAssetAmount,parseAssetAmount} from '../../markets/amount.js';
import type {Asset,IncentiveQuote} from '../../markets/provider.js';
import {Zap} from 'lucide-react';
import {incentiveAlert} from './optimistic-incentive.js';
import {AmountField} from './amount-field.js';
import {Button} from './button.js';
import {Sheet} from './sheet.js';

/** Why an amount does not fit the venue's limits, or null. Same copy as the controller, which checks it again. */
function venueLimit(market:PlotReadMarket,venue:PlotVenue,value:bigint,format:(value:bigint)=>string):string|null{
 if(value<1n)return null;
 const total=market.options.reduce((sum,o)=>sum+BigInt(o.stake??'0'),0n),pool=BigInt(venue.maxPool),left=pool>total?pool-total:0n;
 if(value<BigInt(venue.minBet))return `Minimum bet is ${format(BigInt(venue.minBet))}.`;
 if(value>BigInt(venue.maxBet))return `Maximum bet is ${format(BigInt(venue.maxBet))}.`;
 if(value>left)return `This market can take up to ${format(left)} more.`;
 return null;
}

/** Up to three quick amounts within the venue's per-bet limits. */
function venueQuick(venue:PlotVenue,asset:Asset):string[]{
 const one=10n**BigInt(asset.decimals),min=BigInt(venue.minBet),max=BigInt(venue.maxBet);
 return [1n,5n,10n,25n,50n,100n].filter(n=>n*one>=min&&n*one<=max).slice(0,3).map(String);
}

/**
 * Amount and consequences of one bet. `stake` is what the viewer already has on this option.
 * On a venue market (Byte) there is no estimate: the venue sets the payout. With `onTopUp`, an amount over
 * the balance offers a card top-up instead of confirming.
 * With `bounty` (the backed option of a market that takes bounties) the viewer may also add a bounty; it is sent
 * as its own transaction right after the bet, and `onConfirm` gets its units.
 */
export function BetSheet({market,optionId,asset,balance,stake,busy,blocked,onClose,onConfirm,onTopUp,bounty}:{market:PlotReadMarket;optionId:string;asset:Asset;balance:bigint|null;stake:bigint;busy:boolean;blocked:boolean;onClose:()=>void;onConfirm:(amount:string,bountyUnits?:string)=>void;onTopUp?:(amount:string)=>void;bounty?:{quote:IncentiveQuote|null;quoteError:string|null;paidBy:string}}){
 const [amount,setAmount]=useState('');
 const [boost,setBoost]=useState(false),[boostUnits,setBoostUnits]=useState<bigint|null>(null);
 const format=(value:bigint)=>`${formatAssetAmount(value,asset)} ${asset.symbol}`;
 const index=market.options.findIndex(option=>option.id===optionId),label=market.options[index]?.label??optionId;
 const tone=index===0?'positive':'negative';
 const venue=market.venue??null;
 const value=parseAssetAmount(amount,asset.decimals)??0n,overBalance=balance!==null&&value>balance;
 const limit=venue?venueLimit(market,venue,value,format):null;
 const estimate=!venue&&value>0n&&!overBalance?plotEstimate(market,optionId,value.toString(),stake.toString()):null;
 const net=estimate?BigInt(estimate.net):0n;
 const feePct=market.treasuryBps!==null&&market.streamerBps!==null?(market.treasuryBps+market.streamerBps)/100:null;
 // The server computes what is really missing; this is only an estimate, at least 1 whole unit.
 const one=10n**BigInt(asset.decimals),topUp=!!onTopUp&&overBalance&&!limit,missing=topUp&&balance!==null?(value-balance>one?value-balance:one):0n;
 // The optional bounty: quick amounts inside Byte's window; bet and bounty together must fit the balance.
 const quote=bounty?.quote??null,boostQuick=quote?[1n,5n,10n,25n].map(n=>n*one).filter(units=>units>=BigInt(quote.minUnits)&&units<=BigInt(quote.maxUnits)).slice(0,3):[];
 // A switch turned on before Byte's window arrived picks its default amount once it does.
 useEffect(()=>{if(boost&&boostUnits===null&&boostQuick.length)setBoostUnits(boostQuick[Math.min(1,boostQuick.length-1)]);},[boost,boostUnits,boostQuick.join()]);
 const boosting=!!bounty&&boost,boostValue=boosting?boostUnits??0n:0n,total=value+boostValue;
 const boostAlert=boosting?(bounty.quoteError??(quote?.open===false?'Bounties are closed for this market.':quote&&boostValue>0n?incentiveAlert(boostValue,quote,null,asset):null)):null;
 const overTotal=boosting&&balance!==null&&value>0n&&!overBalance&&total>balance;
 const boostBlocked=boosting&&(!quote||!quote.open||!boostQuick.length||boostValue<=0n||!!boostAlert||overTotal);
 const disabled=blocked||balance===null||value<1n||(overBalance&&(!onTopUp||boosting))||!!limit||boostBlocked;
 const closes=new Date(market.closesAt).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
 return <Sheet label="Confirm bet" title="Your bet" tone={tone} locked={busy} onClose={onClose}><form onSubmit={event=>{event.preventDefault();if(disabled||busy)return;if(topUp&&!boosting)onTopUp!(value.toString());else onConfirm(value.toString(),boosting?boostValue.toString():undefined);}}>
  <p>{market.title&&<>{market.title} · </>}<strong className="phone-bet-choice">{label}</strong></p>
  <AmountField asset={asset} label={`${asset.symbol} to bet`} value={amount} balance={balance} onChange={setAmount} {...venue&&{quick:venueQuick(venue,asset),cap:BigInt(venue.maxBet),topUp:!!onTopUp&&!boost}}/>
  {venue&&<div className="phone-bet-estimate phone-bet-venue" aria-live="polite">
   {value>0n&&!limit&&<div><span>Your bet</span><b>{format(value)}{stake>0n&&<small> · position {format(stake+value)}</small>}</b></div>}
   <div><span>Limits</span><b>Min {formatAssetAmount(venue.minBet,asset)} · max {formatAssetAmount(venue.maxBet,asset)} {asset.symbol} per bet</b></div>
   <div><span>Closes</span><b>{closes}</b></div>
   <div><span>Network fee</span><b>Paid in SOL · Plot adds the SOL if your wallet has none</b></div>
   <small>{venue.by} sets the payout from the final pool and when you bet. You see it after the result.</small>
  </div>}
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
  {bounty&&<fieldset className="phone-bet-bounty" data-on={boost?'true':undefined}>
   <label className="phone-bet-bounty-toggle">
    <input type="checkbox" role="switch" checked={boost} disabled={busy} onChange={event=>{setBoost(event.target.checked);if(event.target.checked&&boostUnits===null&&boostQuick.length)setBoostUnits(boostQuick[Math.min(1,boostQuick.length-1)]);}}/>
    <Zap size={16} aria-hidden="true"/>
    <span>Also add a bounty to {label}<small>Optional · paid out by {bounty.paidBy} if {label} wins · refunded otherwise</small></span>
   </label>
   {boost&&<>
    {quote?<div className="phone-bet-bounty-quick" role="group" aria-label="Bounty amount">{boostQuick.map(units=><button type="button" key={String(units)} aria-pressed={boostUnits===units} aria-label={`Bounty of ${format(units)}`} onClick={()=>setBoostUnits(units)}>+{formatAssetAmount(units,asset)}</button>)}</div>
     :!bounty.quoteError&&<p className="phone-bet-bounty-note">Checking the bounty window…</p>}
    {quote?.open&&!boostQuick.length&&<p role="alert">No bounty amount fits Byte's window right now: {formatAssetAmount(quote.minUnits,asset)} to {formatAssetAmount(quote.maxUnits,asset)} {asset.symbol}.</p>}
    <p className="phone-bet-bounty-note">Sent right after your bet, as its own transaction.</p>
    {boostAlert&&<p role="alert">{boostAlert}</p>}
    {overTotal&&<p role="alert">Bet and bounty exceed your balance of {format(balance)}.</p>}
   </>}
  </fieldset>}
  {limit&&<p role="alert">{limit}</p>}
  {overBalance&&(!onTopUp||boosting)&&!limit&&<p role="alert">Exceeds your balance of {format(balance)}.</p>}
  <Button type="submit" className="phone-confirm" tone={tone} loading={busy} disabled={disabled}>{topUp&&!boosting?<span>Add {format(missing)} by card</span>:<><span>{boosting?'Confirm bet + bounty':'Confirm bet'}</span>{value>0n&&!overBalance&&!limit&&<span>{format(boosting?total:value)}</span>}</>}</Button>
 </form></Sheet>;
}
