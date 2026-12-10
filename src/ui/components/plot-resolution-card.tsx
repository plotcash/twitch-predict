import {Check,Minus,RotateCcw,ShieldCheck,Trophy,X} from 'lucide-react';
import type {PlotAccount} from '../../plot/plot-account-client.js';
import type {ShownPosition} from '../../plot/pending-bet.js';
import {plotChannelLabel,type PlotReadMarket} from '../../plot/plot-read-client.js';
import {accountFinalized} from '../../plot/plot-action-guards.js';
import {formatAssetAmount,plotAsset} from '../../markets/amount.js';
import type {Asset} from '../../markets/provider.js';
import {MatchEvidence} from './match-evidence.js';
import {StreamerAvatar} from './market-head.js';
import {LolBadge} from './lol-badge.js';
import {TradingBadge,utcTime} from './trading-badge.js';
import {TradingDetails} from './trading-details.js';
import {lolMarketKind} from '../lib/lol-market.js';
import {IncentiveResult} from './optimistic-incentive.js';

/** Settled or active personal receipt for u64 PLOT positions without Number precision loss. */
export function PlotResolutionCard({
 market,
 asset=plotAsset,
 network='devnet',
 account,
 position,
 paidBy,
}:{
 market:PlotReadMarket;
 asset?:Asset;
 network?:string;
 account:PlotAccount|null;
 /** `pending`: verified on-chain, not finalized yet. */
 position:ShownPosition;
 /** External venue (Byte) that pays to the wallet; its fees are inside the payout. Absent for PLOT. */
 paidBy?:string;
}){
 const format=(value:bigint|string)=>formatAssetAmount(value,asset);
 // Typographic minus (U+2212) for losses, never a hyphen.
 const signed=(value:bigint)=>(value>0n?'+':value<0n?'−':'')+format(value<0n?-value:value);
 const confirmed=accountFinalized(account)&&market.chainStatus===position.chainStatus;
 const canceled=market.chainStatus==='canceled';
 const resolved=market.chainStatus==='resolved';
 const ended=canceled||resolved;
 const stake=BigInt(position.stake);
 const payout=confirmed&&position.payout!==null?BigInt(position.payout):null;
 const net=payout!==null?payout-stake:null;
 const chosenLabel=market.options.find(o=>o.id===position.optionId)?.label??position.optionId;
 const winner=market.winnerId?market.options.find(o=>o.id===market.winnerId):undefined;
 const losers=market.winnerId?market.options.filter(o=>o.id!==market.winnerId).map(o=>o.label??o.id).join(', '):'';
 const hit=resolved&&(market.winnerId?position.optionId===market.winnerId:payout!==null&&payout>0n);
 const title=market.title??'Untitled market';
 const money=canceled?'Refund':'Payout';
 // The server sends it once the result is final; the viewer never has to claim.
 // A venue pays to the wallet on its own: a refund shows while it is on its way, a payout once it is observed.
 const delivery=payout===null||payout===0n?null
  :paidBy?(canceled?(position.claimed?'Refunded to your wallet':'Sending your refund to your wallet…'):position.claimed?'Paid to your wallet':null)
  :position.claimed?`${money} added to your balance`:`Sending your ${money.toLowerCase()} to your balance…`;
 // A won venue bet whose payout is not observed yet: the result is final, only the transfer is pending.
 const payoutPending=!!paidBy&&confirmed&&resolved&&hit&&payout===null;
 const unknown=paidBy?'Pending':'Confirming';

 const channel=<span className="resolution-channel"><StreamerAvatar channel={plotChannelLabel(market)} login={market.broadcasterLogin}/>@{plotChannelLabel(market)}</span>;
 const lolKind=lolMarketKind(market.title);
 const heading=lolKind?<div className="resolution-title-row"><LolBadge kind={lolKind} champion={market.match?.champion}/><h3>{title}</h3></div>
  :market.trading?<div className="resolution-title-row"><TradingBadge symbol={market.trading.asset.symbol} template={market.trading.template}/><h3>{title}</h3></div>:<h3>{title}</h3>;
 if(!ended){
  return <div className="phone-position-receipt" role="group" aria-label={`Your bet on ${title}`}>
   <div className="resolution-meta">{channel}</div>
   {heading}
   <dl className="phone-receipt">
    <div><dt>Your choice</dt><dd>{chosenLabel}</dd></div>
    <div><dt>Bet</dt><dd>{format(position.stake)} {asset.symbol}</dd></div>
    {market.trading&&<div><dt>Decided after</dt><dd>{utcTime(market.trading.windowEnd)}</dd></div>}
    <div><dt>Status</dt><dd>{position.pending?'Confirming your bet':market.chainStatus==='open'?'Open · awaiting close':'Awaiting resolution'}</dd></div>
   </dl>
  </div>;
 }

 const state=canceled?'void':hit?'won':'lost';
 // The venue's bounty per option above 0. Its amounts never enter the bet, the payout or the net.
 const bounties=market.options.flatMap(option=>{const incentive=market.incentives?.options.find(entry=>entry.outcomeId===option.id);return incentive&&BigInt(incentive.amount)>0n?[{option,incentive}]:[];});
 const PersonalIcon=canceled?RotateCcw:hit?Trophy:X;
 const personalHeading=payoutPending
  ?'Payout pending'
  :payout===null
  ?'Confirming settlement on-chain'
  :canceled
   ?'Bet refunded · No gain or loss'
   :net!>0n
    ?'Your net profit'
    :net!<0n
     ?'Your net loss'
     :'No gain or loss';
 const personalTone=payout!==null&&!canceled?(net!>0n?'positive':net!<0n?'negative':'neutral'):'neutral';

 return <article className="plot-resolution count" data-state={state} aria-label={`Resolution of ${title}`}>
  <div className="resolution-content">
   <div className="resolution-meta">
    {channel}
    <span><ShieldCheck size={13} aria-hidden="true"/>{canceled?'Canceled · Refund':network==='devnet'?'Resolved on Devnet':'Resolved'}</span>
   </div>
   {heading}
   <div className="resolution-outcomes" aria-label="Market result">
    {market.options.map(option=>{
     const label=option.label??option.id;
     const isWin=!canceled&&((market.winnerId&&option.id===market.winnerId)||(!market.winnerId&&hit&&option.id===position.optionId));
     const cls=canceled?'neutral':isWin?'winner':'loser';
     return <div className={`resolution-outcome ${cls}`} key={option.id}>
      <span>{canceled?<Minus size={15} aria-hidden="true"/>:isWin?<Check size={15} aria-hidden="true"/>:<X size={15} aria-hidden="true"/>}<strong>{label}</strong></span>
      <span>{canceled?'Voided':isWin?'Won':'Lost'}</span>
     </div>;
    })}
   </div>
   {winner&&!canceled&&<p className="resolution-result" style={{marginTop:10}}>Official result: <strong>{winner.label??winner.id}</strong>{losers?` · lost ${losers}`:''}</p>}
   {market.match&&<MatchEvidence match={market.match}/>}
   {market.trading&&<TradingDetails trading={market.trading} login={market.broadcasterLogin} decided canceled={canceled}/>}
   {bounties.length>0&&<section className="resolution-bounty" aria-label="Bounty result">
    {bounties.map(({option,incentive})=><IncentiveResult key={option.id} incentive={incentive} outcomeTitle={option.label??option.id} paidBy={market.venue?.by??'Byte'} winnerId={market.winnerId} canceled={canceled} asset={asset}/>)}
   </section>}
   <section className={`resolution-personal ${personalTone}`} aria-label="Your result">
    <div className="resolution-label"><PersonalIcon size={17} aria-hidden="true"/><span>{personalHeading}</span></div>
    {payout!==null&&net!==null?(
     <p className="resolution-net" aria-label={`Net ${signed(net)} ${asset.symbol}`}>
      <span className="resolution-net-value">{signed(net)}</span>{' '}
      <span className="resolution-net-unit">{asset.symbol}</span>
     </p>
    ):(
     <p className="resolution-caption">{payoutPending?`${paidBy} sends it to your wallet automatically.`:'Confirming your payout on Solana…'}</p>
    )}
   </section>
   <dl className="resolution-receipt" style={{display:'grid',gridTemplateColumns:'1fr auto',gap:'8px 16px'}}>
    <dt>Your choice</dt><dd>{chosenLabel}</dd>
    <dt>Your bet</dt><dd>{format(position.stake)} {asset.symbol}</dd>
    <dt>{canceled?'Total payout (refund)':'Total payout (includes stake)'}</dt>
    <dd>{payout===null?unknown:`${format(payout.toString())} ${asset.symbol}`}</dd>
    <dt>Net</dt>
    <dd>{net===null?unknown:`${signed(net)} ${asset.symbol}`}</dd>
    {paidBy?<><dt>Fees</dt><dd>Included by {paidBy} in the payout</dd></>:<>
    <dt>Streamer / treasury fee</dt>
    <dd>{market.streamerFee===null||market.treasuryFee===null?'Confirming':`${format(market.streamerFee)} ${asset.symbol} / ${format(market.treasuryFee)} ${asset.symbol}`}</dd>
    </>}
   </dl>
   {delivery&&<p className="resolution-delivery" role="status">{position.claimed&&<Check size={15} aria-hidden="true"/>}{delivery}</p>}
  </div>
 </article>;
}
