import {useEffect} from 'react';
import {ArrowUpDown,TrendingUp,Zap} from 'lucide-react';
import type {TradingTemplate} from '../../trading/types.js';

export const tradingTemplateLabels:Record<TradingTemplate,string>={direction:'Higher or lower',move:'Big move',momentum:'Momentum'};
const icons={direction:TrendingUp,move:ArrowUpDown,momentum:Zap};

/** "15:20 UTC", for cards that must not pull in the on-demand trading module. */
export const utcTime=(at:string|number)=>`${new Date(at).toISOString().slice(11,16)} UTC`;

/** Trading styles live in /trading-context.css, loaded once and only on pages that show trading data. */
export function useTradingStyles(){
 useEffect(()=>{
  if(document.querySelector('link[data-trading-context-styles]'))return;
  const link=document.createElement('link');link.rel='stylesheet';link.href='/trading-context.css';link.dataset.tradingContextStyles='true';
  document.head.append(link);
 },[]);
}

/** Glass tile next to the title of an automatic trading market: the asset it tracks and the kind of question. */
export function TradingBadge({symbol,template}:{symbol:string;template:TradingTemplate}){
 const Icon=icons[template];
 useTradingStyles();
 return <span className="trading-badge" data-template={template} role="img" aria-label={`${symbol} price market · ${tradingTemplateLabels[template]}`}>
  <span className="trading-badge-symbol" aria-hidden="true">{symbol.slice(0,6)}</span>
  <Icon className="trading-badge-icon" size={16} aria-hidden="true"/>
 </span>;
}
