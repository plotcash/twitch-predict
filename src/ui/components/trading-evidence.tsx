import {useEffect,useState} from 'react';
import {ArrowDown,ArrowUp,Clock,ExternalLink,Minus,RotateCcw} from 'lucide-react';
import type {TradingContext} from '../../cloud/trading-context.js';
import type {PlotTrading} from '../../plot/plot-read-client.js';
import {formatPercent,formatPriceUsd} from '../../trading/format.js';
import type {TradingCancelReason} from '../../trading/types.js';

const CONTEXT_TTL_MS=60_000;
const contexts=new Map<string,{at:number;value:Promise<TradingContext|null>}>();

/** The channel's #183 context, shared by every card of that channel. Without it the cards just leave out what it adds. */
export function useChannelContext(login:string|null|undefined){
 const [context,setContext]=useState<TradingContext|null>(null);
 useEffect(()=>{
  if(!login)return;
  const key=login.toLowerCase();
  let cached=contexts.get(key);
  if(!cached||Date.now()-cached.at>CONTEXT_TTL_MS){
   const value=fetch(`/api/trading/${encodeURIComponent(key)}/context`,{headers:{accept:'application/json'}})
    .then(async response=>response.ok?((await response.json()) as {context?:TradingContext}).context??null:null)
    .catch(()=>{contexts.delete(key);return null;});
   cached={at:Date.now(),value};contexts.set(key,cached);
  }
  let live=true;
  cached.value.then(value=>{if(live)setContext(value);});
  return()=>{live=false;};
 },[login]);
 return context;
}

/** "15:20 UTC". */
export const utcTime=(at:string|number)=>`${new Date(at).toISOString().slice(11,16)} UTC`;
const localTime=(iso:string)=>new Date(iso).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const titleCase=(value:string)=>value.replace(/[-_]+/g,' ').replace(/\b\p{L}/gu,letter=>letter.toUpperCase());
const shortAddress=(value:string)=>`${value.slice(0,4)}…${value.slice(-4)}`;

/** "CoinGecko", or "GeckoTerminal, pool Orca SOL / USDC" when the channel's context names the same pool. */
export function tradingSourceLabel(trading:PlotTrading,context?:TradingContext|null){
 if(trading.source==='coingecko_market_chart'||trading.asset.kind!=='solana_token')return 'CoinGecko';
 const onchain=context?.onchain?.pool===trading.asset.pool?context.onchain:null;
 return `GeckoTerminal, pool ${onchain?`${onchain.dex?titleCase(onchain.dex)+' ':''}${onchain.poolName}`:shortAddress(trading.asset.pool)}`;
}

/** Public page with the price series the market was read from. */
export function tradingSeriesLink(trading:PlotTrading){
 return trading.asset.kind==='solana_token'&&trading.source==='onchain_pool_ohlcv'
  ?{href:`https://www.geckoterminal.com/solana/pools/${trading.asset.pool}`,label:'See the price chart on GeckoTerminal'}
  :trading.asset.kind==='coin'?{href:`https://www.coingecko.com/en/coins/${encodeURIComponent(trading.asset.coingeckoId)}`,label:'See the price chart on CoinGecko'}:null;
}

/** What the market asks, in plain words. */
export function tradingQuestion(trading:PlotTrading){
 const {symbol}=trading.asset,start=utcTime(trading.windowStart),end=utcTime(trading.windowEnd);
 if(trading.rule==='close_above_open')return `Yes wins if ${symbol} is higher at ${end} than at ${start}.`;
 if(trading.rule==='close_below_open')return `Yes wins if ${symbol} is lower at ${end} than at ${start}.`;
 return `Yes wins if ${symbol} moves ${trading.thresholdPct===null?'the threshold':formatPercent(trading.thresholdPct)} or more, up or down, between ${start} and ${end}.`;
}

function threshold(trading:PlotTrading){
 const start=utcTime(trading.windowStart);
 if(trading.rule==='close_above_open')return `Above the ${start} price (USD). A tie is No.`;
 if(trading.rule==='close_below_open')return `Below the ${start} price (USD). A tie is No.`;
 return trading.thresholdPct===null?'—':`±${formatPercent(trading.thresholdPct)} from the ${start} price (USD)`;
}

function Attribution({onchain}:{onchain:boolean}){
 return <p className="trading-attribution">{onchain
  ?<>On-chain data provided by <a href="https://www.geckoterminal.com" target="_blank" rel="noopener noreferrer">GeckoTerminal</a></>
  :<>Price data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener noreferrer">CoinGecko</a></>}</p>;
}

/** An open or locked trading market: what it predicts, when it is decided, against what and with which data. */
export function TradingMarketInfo({trading,login,now=Date.now()}:{trading:PlotTrading;login?:string|null;now?:number}){
 const context=useChannelContext(login);
 const started=now>=Date.parse(trading.windowStart),directional=trading.rule!=='abs_change_at_least_threshold',start=utcTime(trading.windowStart);
 const reference=trading.reference&&trading.reference.at===Date.parse(trading.windowStart)?trading.reference:null;
 return <section className="trading-info" aria-label="How this market is decided">
  <p className="trading-info-question">{tradingQuestion(trading)}</p>
  {!started&&<p className="trading-info-pending"><Clock size={14} aria-hidden="true"/>{directional?'The reference price':'The start price'} is taken at {start}.</p>}
  <dl className="trading-facts">
   <div><dt>Window</dt><dd>{utcTime(trading.windowStart).slice(0,5)}–{utcTime(trading.windowEnd)}<small>{localTime(trading.windowStart)}–{localTime(trading.windowEnd)} your time</small></dd></div>
   <div><dt>Threshold</dt><dd>{threshold(trading)}</dd></div>
   {directional&&started&&<div><dt>Reference price</dt><dd>{reference?<>{formatPriceUsd(reference.price)} USD<small>at {start}</small></>:<>{start} price<small>Shown once the source publishes it</small></>}</dd></div>}
   <div><dt>Source</dt><dd>{tradingSourceLabel(trading,context)}</dd></div>
  </dl>
  {context?.moves&&<p className="trading-info-history">{context.moves.text}. Past data, not advice.</p>}
  <Attribution onchain={trading.source==='onchain_pool_ohlcv'}/>
 </section>;
}

const cancelReasons:Record<TradingCancelReason,string>={
 missing_point:'the source never published one of the two prices',
 data_unavailable:'the price source kept failing for 2 hours',
 invalid_window:'its time window was not valid',
};

/** A decided trading market: both prices with their time and source, the change and, if canceled, why. */
export function TradingEvidence({trading,login,canceled}:{trading:PlotTrading;login?:string|null;canceled:boolean}){
 const context=useChannelContext(login);
 const evidence=trading.evidence,source=tradingSourceLabel(trading,context),link=tradingSeriesLink(trading);
 const at=(iso:string)=>evidence?.points.find(point=>point.at===Date.parse(iso))??null;
 const start=at(trading.windowStart),end=at(trading.windowEnd);
 const change=evidence?.changePct??(start&&end?((end.price-start.price)/start.price)*100:null);
 const direction=change===null?null:change>0?'up':change<0?'down':'flat';
 const DirectionIcon=direction==='up'?ArrowUp:direction==='down'?ArrowDown:Minus;
 const reason=evidence?.cancelReason?cancelReasons[evidence.cancelReason]:null;
 const price=(point:typeof start)=>point?`${formatPriceUsd(point.price)} USD`:'Not published';
 return <section className="trading-evidence" aria-label="Price data that decided this market">
  {canceled&&<p className="trading-evidence-cancel"><RotateCcw size={15} aria-hidden="true"/>{reason?`Canceled because ${reason}.`:'Canceled.'} Every bet was refunded.</p>}
  <dl className="trading-facts">
   <div><dt>Start price<small>{utcTime(trading.windowStart)}</small></dt><dd>{price(start)}<small>{source}</small></dd></div>
   <div><dt>End price<small>{utcTime(trading.windowEnd)}</small></dt><dd>{price(end)}<small>{source}</small></dd></div>
   {change!==null&&<div><dt>Change</dt><dd data-direction={direction}><span className="trading-change"><DirectionIcon size={14} aria-hidden="true"/>{direction==='flat'?'No change':`${direction==='up'?'Up':'Down'} ${formatPercent(change)}`}</span>
    {trading.rule==='abs_change_at_least_threshold'&&trading.thresholdPct!==null&&<small>Needed ±{formatPercent(trading.thresholdPct)}</small>}</dd></div>}
  </dl>
  {link&&<a className="trading-series-link" href={link.href} target="_blank" rel="noopener noreferrer">{link.label}<ExternalLink size={14} aria-hidden="true"/><span className="phone-sr-only"> (opens in a new tab)</span></a>}
  <Attribution onchain={trading.source==='onchain_pool_ohlcv'}/>
 </section>;
}

export {TradingContextCard} from './trading-context-card.js';

/** Loaded on demand by trading-details.tsx, which also loads the styles: the rule while the market is live, the evidence once it is decided. */
export function TradingDetails({trading,login,decided,canceled}:{trading:PlotTrading;login?:string|null;decided:boolean;canceled:boolean}){
 return decided||trading.evidence?<TradingEvidence trading={trading} login={login} canceled={canceled}/>:<TradingMarketInfo trading={trading} login={login}/>;
}
