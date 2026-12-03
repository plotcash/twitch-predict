import {Check,Minus,RotateCcw,ShieldCheck,Trophy,X} from 'lucide-react';
import type {PlotAccount} from '../../plot/plot-account-client.js';
import {plotChannelLabel,type PlotReadMarket} from '../../plot/plot-read-client.js';
import {accountFinalized,claimAvailable} from '../../plot/plot-action-guards.js';
import {formatAssetAmount,plotAsset} from '../../markets/amount.js';
import type {Asset} from '../../markets/provider.js';
import {Button} from './button.js';

type PlotPosition=PlotAccount['positions'][number];

/** Settled or active personal receipt for u64 PLOT positions without Number precision loss. */
export function PlotResolutionCard({
 market,
 asset=plotAsset,
 network='devnet',
 account,
 position,
 busy,
 pending,
 onDetail,
 onClaim,
}:{
 market:PlotReadMarket;
 asset?:Asset;
 network?:string;
 account:PlotAccount|null;
 position:PlotPosition;
 busy:boolean;
 pending:boolean;
 onDetail?:()=>void;
 onClaim:()=>void;
}){
 const format=(value:bigint|string)=>formatAssetAmount(value,asset);
 const signed=(value:bigint)=>(value>0n?'+':'')+format(value);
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
 const canClaim=claimAvailable(account,market)&&!busy&&!pending;

 if(!ended){
  return <div className="phone-position-receipt" role="group" aria-label={`Your bet on ${title}`}>
   <div className="resolution-meta"><span>@{plotChannelLabel(market)}</span></div>
   <h3>{title}</h3>
   <dl className="phone-receipt">
    <div><dt>Your choice</dt><dd>{chosenLabel}</dd></div>
    <div><dt>Bet</dt><dd>{format(position.stake)} {asset.symbol}</dd></div>
    <div><dt>Status</dt><dd>{market.chainStatus==='open'?'Open · awaiting close':'Awaiting resolution'}</dd></div>
   </dl>
  </div>;
 }

 const state=canceled?'void':hit?'won':'lost';
 const PersonalIcon=canceled?RotateCcw:hit?Trophy:X;
 const personalHeading=payout===null
  ?'Confirming settlement on-chain'
  :canceled
   ?'Bet refunded · No gain or loss'
   :net!>0n
    ?'Net profit personal'
    :net!<0n
     ?'Net loss personal'
     :'No gain or loss';
 const personalTone=payout!==null&&!canceled?(net!>0n?'positive':net!<0n?'negative':'neutral'):'neutral';

 return <article className={`plot-resolution count${onDetail?' resolution-clickable':''}`} data-state={state} aria-label={`Resolution of ${title}`}>
  <div className="resolution-content">
   <div className="resolution-meta">
    <span>@{plotChannelLabel(market)}</span>
    <span><ShieldCheck size={13} aria-hidden="true"/>{canceled?'Canceled · Refund':network==='devnet'?'Resolved on Devnet':'Resolved'}</span>
   </div>
   <h3>{onDetail?<a className="resolution-market-link" href={`?market=${encodeURIComponent(market.id)}`} onClick={event=>{if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&event.button===0){event.preventDefault();onDetail();}}}>{title}</a>:title}</h3>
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
   <section className={`resolution-personal ${personalTone}`} aria-label="Your result">
    <div className="resolution-label"><PersonalIcon size={17} aria-hidden="true"/><span>{personalHeading}</span></div>
    {payout!==null&&net!==null?(
     <p className="resolution-net" aria-label={`Net ${signed(net)} ${asset.symbol}`}>
      <span className="resolution-net-value">{signed(net)}</span>{' '}
      <span className="resolution-net-unit">{asset.symbol}</span>
     </p>
    ):(
     <p className="resolution-caption">Payout and net: confirming lectura finalizada.</p>
    )}
   </section>
   <dl className="resolution-receipt" style={{display:'grid',gridTemplateColumns:'1fr auto',gap:'8px 16px'}}>
    <dt>Your choice</dt><dd>{chosenLabel}</dd>
    <dt>Your bet</dt><dd>{format(position.stake)} {asset.symbol}</dd>
    <dt>{canceled?'Total payout (refund)':'Total payout (includes stake)'}</dt>
    <dd>{payout===null?'Confirming':`${format(payout.toString())} ${asset.symbol}`}</dd>
    <dt>Net</dt>
    <dd>{net===null?'Confirming':`${signed(net)} ${asset.symbol}`}</dd>
    <dt>Streamer / treasury fee</dt>
    <dd>{market.streamerFee===null||market.treasuryFee===null?'Confirming':`${format(market.streamerFee)} ${asset.symbol} / ${format(market.treasuryFee)} ${asset.symbol}`}</dd>
   </dl>
   <p className="resolution-caption" style={{marginTop:10}}>
    Your choice: {chosenLabel} · Bet: {format(position.stake)} {asset.symbol} · {payout===null||net===null?'Payout and net: confirming':`Total payout: ${format(payout)} ${asset.symbol} · Net: ${signed(payout-stake)} ${asset.symbol}`}
   </p>
   <Button
    type="button"
    className="points-claim"
    disabled={!canClaim}
    onClick={onClaim}
   >
    {position.claimed?'Claimed':payout===0n?'Nothing to claim':'Prepare claim'}
   </Button>
  </div>
 </article>;
}
