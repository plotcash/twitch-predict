import {type ReactNode,useId,useState} from 'react';
import {marketPastClose} from '../../plot/plot-action-guards.js';
import {Check,ChevronRight,Plus,Zap} from 'lucide-react';
import {plotChannelLabel,type PlotReadMarket} from '../../plot/plot-read-client.js';
import {formatAssetAmount,plotAsset} from '../../markets/amount.js';
import type {Asset} from '../../markets/provider.js';
import {Button} from './button.js';
import {MatchEvidence} from './match-evidence.js';
import {MarketHead} from './market-head.js';
import {LolBadge} from './lol-badge.js';
import {TradingBadge} from './trading-badge.js';
import {TradingDetails} from './trading-details.js';
import {lolMarketKind} from '../lib/lol-market.js';
import {PhoneGlass as Glass} from './phone-glass.js';
import {IncentiveResult,shownIncentives} from './optimistic-incentive.js';

/** PLOT values remain decimal strings so u64 balances are never rounded by JS. */
export function PlotMarketCard({
 market,
 asset=plotAsset,
 chosenOutcome,
 chosenStake,
 chosenPending=false,
 onChoose,
 enabled=true,
 tradingContext=true,
 onAddIncentive,
 children,
}:{
 market:PlotReadMarket;
 asset?:Asset;
 chosenOutcome?:string;
 chosenStake?:string;
 /** The chosen stake includes a bet verified on-chain that has not finalized yet. */
 chosenPending?:boolean;
 onChoose:(id:string)=>void;
 enabled?:boolean;
 /** Reads the channel's trading context for the trading details. Off where the server says trading is off. */
 tradingContext?:boolean;
 /** Opens the bounty sheet for the backable option. Without it there is no Add button. Bounties come from `market.incentives`. */
 onAddIncentive?:(outcomeId:string)=>void;
 children?:ReactNode;
}){
 const [hovered,setHovered]=useState<string>(),[focused,setFocused]=useState<string>();
 const ready=market.twitchStatus==='open'&&market.chainStatus==='open'&&!marketPastClose(market);
 const stakes=market.options.map(o=>o.stake===null?null:BigInt(o.stake));
 const total=stakes.every(v=>v!==null)?stakes.reduce<bigint>((sum,v)=>sum+v!,0n):null;
 const active=hovered??focused??chosenOutcome;
 const activeIndex=market.options.findIndex(o=>o.id===active);
 const tone=activeIndex<0?'neutral':activeIndex===0?'positive':'negative';
 const status=market.chainStatus===null?'Confirming':ready?'Open':market.chainStatus==='resolved'?'Resolved':market.chainStatus==='canceled'?'Canceled':'Closed';
 const title=market.title??'Untitled market',lolKind=lolMarketKind(market.title);
 const sharePercent=(stake:bigint|null)=>{
  if(total===null||total===0n||stake===null)return '—';
  return `${(stake*100n/total).toString()}%`;
 };
 const barWidth=(stake:bigint|null)=>{
  if(total===null||total===0n||stake===null)return '0%';
  const tenths=stake*1000n/total;
  return `${(tenths/10n).toString()}.${(tenths%10n).toString()}%`;
 };
 const winner=market.winnerId?market.options.find(o=>o.id===market.winnerId):undefined;
 const losers=market.winnerId?market.options.filter(o=>o.id!==market.winnerId).map(o=>o.label??o.id).join(', '):'';
 const settled=market.chainStatus==='resolved'||market.chainStatus==='canceled',paidBy=market.venue?.by??'Byte';
 // While the market is live, a bounty is a gold chip hanging on top of the option it backs; tapping it opens the bounty sheet.
 const bounties=settled?[]:shownIncentives(market),boost=(outcomeId:string)=>bounties.find(b=>b.incentive.outcomeId===outcomeId);
 const describedBy=useId();
 return <Glass data-key={market.id} data-choice-tone={tone} data-chosen-outcome={chosenOutcome} className="phone-market phone-card-clickable phone-market-ember">
  <MarketHead channel={plotChannelLabel(market)} channelName={market.broadcasterName} status={status} live={ready} login={market.broadcasterLogin}/>
  {lolKind?<div className="phone-market-title-row"><LolBadge kind={lolKind} champion={market.match?.champion}/><h2>{title}</h2></div>
   :market.trading?<div className="phone-market-title-row"><TradingBadge symbol={market.trading.asset.symbol} template={market.trading.template}/><h2>{title}</h2></div>:<h2>{title}</h2>}
  <div className="phone-market-meta">
   <span>{total===null?'Confirming':formatAssetAmount(total,asset)} <small>{asset.symbol} at stake</small></span>
   {market.venue?<span>Fees included by {market.venue.by}</span>:market.streamerBps!==null&&market.treasuryBps!==null&&<span>Fee {((market.streamerBps+market.treasuryBps)/100).toFixed(0)}%</span>}
  </div>
  <div className="phone-pool-split" role="img" aria-label={total&&total>0n?`${asset.symbol} distribution: ${market.options.map((o,i)=>`${o.label??o.id} ${sharePercent(stakes[i])}`).join(', ')}`:`No bets: ${market.options.map(o=>o.label??o.id).join(' / ')}`} data-empty={total===null||total===0n?'true':undefined}>
   {market.options.map((option,index)=><span key={option.id} className={`phone-pool-share ${index===0?'phone-pool-first':'phone-pool-second'}`} style={{width:barWidth(stakes[index])}}/>)}
  </div>
  {settled&&shownIncentives(market).map(({incentive,label})=><IncentiveResult key={incentive.outcomeId} incentive={incentive} outcomeTitle={label} paidBy={paidBy} winnerId={market.winnerId} canceled={market.chainStatus==='canceled'} asset={asset}/>)}
  {market.chainStatus==='canceled'&&<p className="phone-result phone-result-refund">Market canceled · Bets refunded</p>}
  {winner&&market.chainStatus!=='canceled'&&<p className="phone-result">Market result: winner {winner.label??winner.id}{losers?` · lost ${losers}`:''}</p>}
  {market.match&&<MatchEvidence match={market.match}/>}
  {market.trading&&<TradingDetails trading={market.trading} login={tradingContext?market.broadcasterLogin:null} decided={settled} canceled={market.chainStatus==='canceled'||market.twitchStatus==='canceled'}/>}
  <div className="phone-outcomes">
   {market.options.map((option,index)=>{
    const label=option.label??option.id;
    const isChosen=chosenOutcome===option.id;
    const staked=isChosen&&!!chosenStake&&BigInt(chosenStake)>0n,pendingLine=staked&&chosenPending;
    const bounty=boost(option.id);
    const button=<Button
     type="button"
     className={`phone-outcome${isChosen?' phone-outcome-chosen':''}`}
     data-chosen={isChosen?'true':undefined}
     data-pending={pendingLine?'true':undefined}
     tone={index===0?'positive':'negative'}
     materialWhenDisabled={isChosen}
     aria-pressed={isChosen}
     disabled={!ready||!enabled}
     onPointerEnter={e=>{if(e.pointerType==='mouse')setHovered(option.id);}}
     onPointerLeave={()=>setHovered(undefined)}
     onFocus={()=>setFocused(option.id)}
     onBlur={()=>setFocused(undefined)}
     onClick={()=>onChoose(option.id)}
    >
     <span className="phone-outcome-name">
      {label}
      {market.winnerId===option.id&&market.chainStatus==='resolved'&&<Check size={14} aria-hidden="true" style={{display:'inline',marginInlineStart:6}}/>}
      {staked&&<small className="phone-outcome-stake">you bet {formatAssetAmount(chosenStake,asset)} {asset.symbol}</small>}
     </span>
     <span className="phone-percentage">{sharePercent(stakes[index])}</span>
     {/* Its own row across the whole button, under the name and the share, so the word never breaks. */}
     {pendingLine&&<small className="phone-outcome-pending">Confirming</small>}
    </Button>;
    if(!bounty)return <span key={option.id} className="phone-outcome-slot">{button}</span>;
    const amount=BigInt(bounty.incentive.amount),backers=bounty.incentive.backers,bountyUnits=`${formatAssetAmount(amount,asset)} ${asset.symbol}`;
    // Nothing to show on a closed market without bounties: "available" would be false.
    if(amount===0n&&!ready)return <span key={option.id} className="phone-outcome-slot">{button}</span>;
    const add=bounty.backed&&ready&&enabled&&market.incentives?.canAdd&&onAddIncentive?()=>onAddIncentive(option.id):undefined;
    // The amount is always written out: on the chip, and the whole rule in its description.
    const rule=amount>0n?`${label} bounty: ${bountyUnits}${backers?` from ${backers} ${backers===1?'backer':'backers'}`:''} · paid out by ${paidBy} if ${label} wins · refunded otherwise`
     :`${label} bounty available · be the first · paid out by ${paidBy} if ${label} wins · refunded otherwise`;
    return <span key={option.id} className="phone-outcome-slot" data-boosted="true">
     <Button type="button" tone="gold" className="phone-boost-chip" data-available={amount===0n?'true':undefined} data-closed={ready?undefined:'true'} disabled={!add} materialWhenDisabled aria-label={add?`Add ${asset.symbol} bounty to ${label}`:undefined} aria-describedby={`${describedBy}-${option.id}`} onClick={event=>{event.stopPropagation();add?.();}}>
      <Zap size={13} aria-hidden="true"/><span className="phone-boost-text">{amount>0n?`+${bountyUnits}${backers?` · ${backers}`:''}`:'Bounty available'}</span>
      {add&&(amount>0n?<ChevronRight size={14} aria-hidden="true"/>:<Plus size={14} aria-hidden="true"/>)}
      <span className="phone-sr-only" id={`${describedBy}-${option.id}`}>{rule}</span>
     </Button>
     {button}
    </span>;
   })}
  </div>
  {children}
 </Glass>;
}
