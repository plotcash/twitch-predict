import {type ReactNode,useState} from 'react';
import {marketPastClose} from '../../plot/plot-action-guards.js';
import {Check} from 'lucide-react';
import {plotChannelLabel,type PlotReadMarket} from '../../plot/plot-read-client.js';
import {formatAssetAmount,plotAsset} from '../../markets/amount.js';
import type {Asset} from '../../markets/provider.js';
import {Button} from './button.js';
import {PhoneGlass as Glass} from './phone-glass.js';

/** PLOT values remain decimal strings so u64 balances are never rounded by JS. */
export function PlotMarketCard({
 market,
 asset=plotAsset,
 selected,
 chosenOutcome,
 chosenStake,
 onChoose,
 onDetail,
 enabled=true,
 children,
}:{
 market:PlotReadMarket;
 asset?:Asset;
 selected?:string;
 chosenOutcome?:string;
 chosenStake?:string;
 onChoose:(id:string)=>void;
 onDetail?:()=>void;
 enabled?:boolean;
 children?:ReactNode;
}){
 const [hovered,setHovered]=useState<string>(),[focused,setFocused]=useState<string>();
 const ready=market.twitchStatus==='open'&&market.chainStatus==='open'&&!marketPastClose(market);
 const stakes=market.options.map(o=>o.stake===null?null:BigInt(o.stake));
 const total=stakes.every(v=>v!==null)?stakes.reduce<bigint>((sum,v)=>sum+v!,0n):null;
 const active=hovered??focused??selected??chosenOutcome;
 const activeIndex=market.options.findIndex(o=>o.id===active);
 const tone=activeIndex<0?'neutral':activeIndex===0?'positive':'negative';
 const status=market.chainStatus===null?'Confirming':ready?'Open':market.chainStatus==='resolved'?'Resolved':market.chainStatus==='canceled'?'Canceled':'Closed';
 const title=market.title??'Untitled market';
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
 return <Glass data-key={market.id} data-choice-tone={tone} data-chosen-outcome={chosenOutcome??selected} className="phone-market phone-card-clickable phone-market-ember">
  <div className="phone-market-top">
   <span className="phone-channel" title={market.broadcasterName??undefined}><span className="streamer-avatar">{plotChannelLabel(market).slice(0,1).toUpperCase()}</span>@{plotChannelLabel(market)}</span>
   <span className="phone-status">{ready?<><span/>Open</>:status}</span>
  </div>
  <h2>{onDetail?<a className="phone-card-link" href={`?market=${encodeURIComponent(market.id)}`} aria-label={`View details: ${title}`} onClick={event=>{if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&event.button===0){event.preventDefault();onDetail();}}}>{title}</a>:title}</h2>
  <div className="phone-market-meta">
   <span>{total===null?'Confirming':formatAssetAmount(total,asset)} <small>{asset.symbol} at stake</small></span>
   {market.streamerBps!==null&&market.treasuryBps!==null&&<span>Fee {((market.streamerBps+market.treasuryBps)/100).toFixed(0)}%</span>}
  </div>
  <div className="phone-pool-split" role="img" aria-label={total&&total>0n?`${asset.symbol} distribution: ${market.options.map((o,i)=>`${o.label??o.id} ${sharePercent(stakes[i])}`).join(', ')}`:`No bets: ${market.options.map(o=>o.label??o.id).join(' / ')}`} data-empty={total===null||total===0n?'true':undefined}>
   {market.options.map((option,index)=><span key={option.id} className={`phone-pool-share ${index===0?'phone-pool-first':'phone-pool-second'}`} style={{width:barWidth(stakes[index])}}/>)}
  </div>
  {market.chainStatus==='canceled'&&<p className="phone-result phone-result-refund">Market canceled · Bets refunded</p>}
  {winner&&market.chainStatus!=='canceled'&&<p className="phone-result">Market result: winner {winner.label??winner.id}{losers?` · lost ${losers}`:''}</p>}
  <div className="phone-outcomes">
   {market.options.map((option,index)=>{
    const label=option.label??option.id;
    const isSelected=selected===option.id;
    const isChosen=chosenOutcome===option.id;
    return <Button
     type="button"
     key={option.id}
     className={`phone-outcome${isChosen||isSelected?' phone-outcome-chosen':''}`}
     data-chosen={isChosen||isSelected?'true':undefined}
     tone={index===0?'positive':'negative'}
     materialWhenDisabled={isChosen}
     aria-pressed={isSelected||isChosen}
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
      {isChosen&&chosenStake&&BigInt(chosenStake)>0n&&<small className="phone-outcome-stake">apostaste {formatAssetAmount(chosenStake,asset)} {asset.symbol}</small>}
     </span>
     <span className="phone-percentage">{sharePercent(stakes[index])}</span>
    </Button>;
   })}
  </div>
  {children}
 </Glass>;
}
