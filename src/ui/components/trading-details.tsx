import {lazy,Suspense} from 'react';
import type {PlotTrading} from '../../plot/plot-read-client.js';
import {useTradingStyles} from './trading-badge.js';

// Only markets with trading data need this code and its styles, so /app does not download them up front.
const Details=lazy(()=>import('./trading-evidence.js').then(module=>({default:module.TradingDetails})));
const ContextCard=lazy(()=>import('./trading-evidence.js').then(module=>({default:module.TradingContextCard})));

/** The rule of a trading market while it is live, and the prices that decided it once `decided`. */
export function TradingDetails(props:{trading:PlotTrading;login?:string|null;decided:boolean;canceled:boolean}){
 useTradingStyles();
 return <Suspense fallback={null}><Details {...props}/></Suspense>;
}

/** The channel's #183 context card, from the same on-demand module. */
export function LazyTradingContextCard({login}:{login:string}){
 return <Suspense fallback={null}><ContextCard login={login}/></Suspense>;
}
