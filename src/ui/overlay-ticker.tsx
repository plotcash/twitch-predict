import {useEffect,useState} from 'react';
import {ArrowDown,ArrowUp,Minus} from 'lucide-react';
import type {TradingContext} from '../cloud/trading-context.js';
import {formatPercent,formatPriceUsd} from '../trading/format.js';
import type {PlotReadMarket} from '../plot/plot-read-client.js';
import {poll} from './lib/poll.js';

const REFRESH_MS=45_000;
const MAX_BACKOFF_MS=10*60_000;
type Ticker={context:TradingContext;outdated:boolean};
/** The trading part of a market as the API sends it (#182); only what the overlay reads. */
type MarketTrading={windowStart:string;windowEnd:string;evidence:unknown};
const tradingOf=(market:PlotReadMarket):MarketTrading|null=>{
 const value=(market as {trading?:unknown}).trading;
 if(typeof value!=='object'||value===null)return null;
 const trading=value as Record<string,unknown>;
 return typeof trading.windowEnd==='string'&&Number.isFinite(Date.parse(trading.windowEnd))&&typeof trading.windowStart==='string'?trading as MarketTrading:null;
};
const hhmm=(iso:string)=>new Date(iso).toISOString().slice(11,16);
const clock=(ms:number)=>{const seconds=Math.max(0,Math.ceil(ms/1000));return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;};

/** The trading market still waiting for its result, newest first: the one the chat is betting on. */
export function activeTradingMarket(markets:PlotReadMarket[]){
 return markets.filter(market=>{const trading=tradingOf(market);return trading&&!trading.evidence&&(market.twitchStatus==='open'||market.twitchStatus==='locked');})
  .sort((a,b)=>Date.parse(b.closesAt)-Date.parse(a.closesAt))[0]??null;
}

/** What the channel is watching, refreshed while visible; null when it watches nothing (404) or never answered. */
function useTicker(login:string,enabled:boolean){
 const [ticker,setTicker]=useState<Ticker|null>(null);
 useEffect(()=>{
  setTicker(null);
  if(!enabled)return;
  const controller=new AbortController();
  let wait=REFRESH_MS;
  const stop=poll(async()=>{
   try{
    const response=await fetch(`/api/trading/${encodeURIComponent(login)}/context`,{signal:controller.signal,headers:{accept:'application/json'}});
    if(response.status===404){wait=Math.min(wait*2,MAX_BACKOFF_MS);setTicker(null);return;}
    if(!response.ok)throw new Error(String(response.status));
    const {context}=await response.json() as {context:TradingContext};
    wait=REFRESH_MS;
    setTicker({context,outdated:false});
   }catch{if(!controller.signal.aborted)setTicker(current=>current&&{...current,outdated:true});}
  },()=>wait);
  return()=>{controller.abort();stop();};
 },[login,enabled]);
 return ticker;
}

function useNow(active:boolean){
 const [now,setNow]=useState(()=>Date.now());
 useEffect(()=>{if(!active)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[active]);
 return now;
}

function Change({value}:{value:number|null}){
 if(value===null||!Number.isFinite(value))return null;
 const flat=Math.abs(value)<0.005,up=value>0;
 return <span className="overlay-ticker-change" data-direction={flat?'flat':up?'up':'down'}>
  {flat?<Minus size={18} aria-hidden="true"/>:up?<ArrowUp size={18} aria-hidden="true"/>:<ArrowDown size={18} aria-hidden="true"/>}
  {flat?'Flat':`${up?'Up':'Down'} ${formatPercent(value)}`} <small>24h</small>
 </span>;
}

/**
 * The overlay ticker (#185): the asset, its price and 24 h change in words and arrow, plus the trading market being
 * bet on. Hidden while trading is off or the channel watches nothing.
 */
export function OverlayTicker({login,enabled,markets}:{login:string;enabled:boolean;markets:PlotReadMarket[]}){
 const ticker=useTicker(login,enabled),market=enabled?activeTradingMarket(markets):null;
 const now=useNow(!!ticker&&!!market);
 if(!ticker)return null;
 const {context}=ticker,trading=market&&tradingOf(market);
 const betting=market&&market.twitchStatus==='open'&&Date.parse(market.closesAt)>now;
 return <section className="overlay-ticker" aria-label={`${context.asset.symbol} price`}>
  <div className="overlay-ticker-quote">
   <strong className="overlay-ticker-symbol">{context.asset.symbol}</strong>
   <span className="overlay-ticker-price" aria-label="Price">{context.priceUsd===null?'No price':formatPriceUsd(context.priceUsd)}</span>
   <Change value={context.change24hPct}/>
  </div>
  {(ticker.outdated||context.stale)&&<p className="overlay-ticker-note">Delayed price</p>}
  {market&&trading&&<div className="overlay-ticker-market" aria-label="Live market">
   <p className="overlay-ticker-title">{market.title??'Prediction'}</p>
   <p className="overlay-ticker-state">{betting?<>Bets close in <b>{clock(Date.parse(market.closesAt)-now)}</b></>:<>Bets closed · result after {hhmm(trading.windowEnd)} UTC</>}</p>
  </div>}
  <p className="overlay-ticker-attribution">Price data by CoinGecko{context.attribution.geckoterminal?' · GeckoTerminal':''}</p>
 </section>;
}
