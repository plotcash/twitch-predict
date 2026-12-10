import {ArrowUpDown,TrendingUp,Zap} from 'lucide-react';
import type {TradingTemplate} from '../../trading/types.js';

export const tradingTemplateLabels:Record<TradingTemplate,string>={direction:'Higher or lower',move:'Big move',momentum:'Momentum'};
const icons={direction:TrendingUp,move:ArrowUpDown,momentum:Zap};

/** Glass tile next to the title of an automatic trading market: the asset it tracks and the kind of question. */
export function TradingBadge({symbol,template}:{symbol:string;template:TradingTemplate}){
 const Icon=icons[template];
 return <span className="trading-badge" data-template={template} role="img" aria-label={`${symbol} price market · ${tradingTemplateLabels[template]}`}>
  <span className="trading-badge-symbol" aria-hidden="true">{symbol.slice(0,6)}</span>
  <Icon className="trading-badge-icon" size={16} aria-hidden="true"/>
 </span>;
}
