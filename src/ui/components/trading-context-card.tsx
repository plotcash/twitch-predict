import {useEffect,useId,useRef,useState} from 'react';
import {ArrowDown,ArrowUp,ChevronRight,Clock,Droplets,ExternalLink,Info,Minus,OctagonAlert,ShieldAlert,ShieldCheck,TriangleAlert} from 'lucide-react';
import type {ContextDirection,ContextPhrase,TradingContext} from '../../cloud/trading-context.js';
import {formatCompactUsd,formatPercent,formatPriceUsd} from '../../trading/format.js';
import type {TradingAsset} from '../../trading/types.js';
import {poll} from '../lib/poll.js';
import {PhoneGlass} from './phone-glass.js';
import {Sheet} from './sheet.js';

type Payload={login:string;displayName:string;assetUpdatedAt:string|null;context:TradingContext};
type Load={status:'loading'}|{status:'none'}|{status:'error'}|{status:'ready';payload:Payload;outdated:boolean};
type Notice={from:string;to:string};

const REFRESH_MS=45_000;
const assetKey=(asset:TradingAsset)=>asset.kind==='coin'?`coin:${asset.coingeckoId}`:`token:${asset.mint}`;

function useStyles(){
 useEffect(()=>{
  if(document.querySelector('link[data-trading-context-styles]'))return;
  const link=document.createElement('link');link.rel='stylesheet';link.href='/trading-context.css';link.dataset.tradingContextStyles='true';
  document.head.append(link);
 },[]);
}

/** The channel's asset, refreshed while the page is visible. 404 means the channel is not watching anything: nothing is shown. */
function useTradingContext(login:string){
 const [load,setLoad]=useState<Load>({status:'loading'}),[notice,setNotice]=useState<Notice|null>(null),[attempt,setAttempt]=useState(0);
 const shown=useRef<TradingAsset|null>(null);
 useEffect(()=>{
  setLoad({status:'loading'});setNotice(null);shown.current=null;
  const controller=new AbortController();
  const stop=poll(async()=>{
   try{
    const response=await fetch(`/api/trading/${encodeURIComponent(login)}/context`,{signal:controller.signal,headers:{accept:'application/json'}});
    if(response.status===404){shown.current=null;setLoad({status:'none'});return;}
    if(!response.ok)throw new Error(String(response.status));
    const payload=await response.json() as Payload,previous=shown.current;
    if(previous&&assetKey(previous)!==assetKey(payload.context.asset))setNotice({from:previous.symbol,to:payload.context.asset.symbol});
    shown.current=payload.context.asset;
    setLoad({status:'ready',payload,outdated:false});
   }catch{
    if(controller.signal.aborted)return;
    setLoad(current=>current.status==='ready'?{...current,outdated:true}:{status:'error'});
   }
  },()=>REFRESH_MS);
  return()=>{controller.abort();stop();};
 },[login,attempt]);
 return {load,notice,dismiss:()=>setNotice(null),retry:()=>setAttempt(value=>value+1)};
}

const hasChange=(value:number|null):value is number=>value!==null&&Number.isFinite(value);

function Change({label,value}:{label:string;value:number|null}){
 if(!hasChange(value))return <li className="trading-ctx-change" data-direction="none"><Minus size={16} aria-hidden="true"/><span><b>{label}</b> no data</span></li>;
 const flat=Math.abs(value)<0.005,up=value>0;
 return <li className="trading-ctx-change" data-direction={flat?'flat':up?'up':'down'}>
  {flat?<Minus size={16} aria-hidden="true"/>:up?<ArrowUp size={16} aria-hidden="true"/>:<ArrowDown size={16} aria-hidden="true"/>}
  <span><b>{label}</b> {flat?'no change':`${up?'rose':'fell'} ${formatPercent(value)}`}</span>
 </li>;
}

function Sparkline({data,symbol}:{data:NonNullable<TradingContext['sparkline']>;symbol:string}){
 const {prices}=data,min=Math.min(...prices),max=Math.max(...prices),span=max-min||1;
 const points=prices.map((price,index)=>`${((index/(prices.length-1))*100).toFixed(2)},${(30-((price-min)/span)*28).toFixed(2)}`).join(' ');
 const trend=prices[prices.length-1]>=prices[0]?'up':'down';
 return <figure className="trading-ctx-spark" data-trend={trend}>
  <svg viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label={`${symbol} price over the last 24 hours, from ${formatPriceUsd(prices[0])} to ${formatPriceUsd(prices[prices.length-1])}`}>
   <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
  </svg>
  <figcaption>Last 24 h</figcaption>
 </figure>;
}

function PhraseIcon({phrase}:{phrase:ContextPhrase}){
 const props={size:20,'aria-hidden':true as const};
 if(phrase.id==='liquidity')return <Droplets {...props}/>;
 if(phrase.id==='pressure'){
  const direction:ContextDirection=phrase.direction??'quiet';
  return direction==='buys'||direction==='up'?<ArrowUp {...props}/>:direction==='sells'||direction==='down'?<ArrowDown {...props}/>:direction==='quiet'?<Clock {...props}/>:<Minus {...props}/>;
 }
 return phrase.tone==='good'?<ShieldCheck {...props}/>:phrase.tone==='danger'?<OctagonAlert {...props}/>:phrase.tone==='warn'?<ShieldAlert {...props}/>:<Info {...props}/>;
}

function Phrases({phrases}:{phrases:ContextPhrase[]}){
 return <ul className="trading-ctx-lines">{phrases.map((phrase,index)=><li key={`${phrase.id}-${index}`} data-tone={phrase.tone}><PhraseIcon phrase={phrase}/><span>{phrase.text}</span></li>)}</ul>;
}

function Attribution({onchain}:{onchain:boolean}){
 return <p className="trading-ctx-attribution"><span>Data provided by</span><a href="https://www.coingecko.com" target="_blank" rel="noopener noreferrer">CoinGecko</a>{onchain&&<><span aria-hidden="true">·</span><span>On-chain data provided by</span><a href="https://www.geckoterminal.com" target="_blank" rel="noopener noreferrer">GeckoTerminal</a></>}</p>;
}

const DAY=24*3_600_000;
function age(iso:string|null,now:number){
 const created=iso?Date.parse(iso):NaN;
 if(!Number.isFinite(created)||created>now)return null;
 const hours=Math.floor((now-created)/3_600_000),days=Math.floor((now-created)/DAY);
 const ago=(count:number,unit:string)=>`${count} ${unit}${count===1?'':'s'} ago`;
 if(days>=365)return ago(Math.floor(days/365),'year');
 if(days>=60)return ago(Math.floor(days/30),'month');
 if(days>=2)return ago(days,'day');
 return hours<1?'less than 1 hour ago':ago(hours,'hour');
}
const authority=(value:'yes'|'no'|'unknown'|null,yes:string,no:string)=>value==='yes'?yes:value==='no'?no:'No data';

function Detail({context,displayName,onClose}:{context:TradingContext;displayName:string;onClose:()=>void}){
 const {asset,onchain}=context,rows:[string,string][]=[];
 const add=(label:string,value:string|null)=>{if(value!==null)rows.push([label,value]);};
 add('Price',context.priceUsd!==null?formatPriceUsd(context.priceUsd):null);
 add('24 h volume',context.volume24hUsd!==null?formatCompactUsd(context.volume24hUsd):null);
 add('Market cap',context.marketCapUsd!==null?`${formatCompactUsd(context.marketCapUsd)}${context.marketCapRank?` (rank #${context.marketCapRank})`:''}`:null);
 if(onchain){
  add('Pool liquidity',`${formatCompactUsd(onchain.poolReserveUsd)} in ${onchain.poolName}${onchain.dex?` (${onchain.dex})`:''}`);
  add('Total token liquidity',onchain.totalReserveUsd!==null?formatCompactUsd(onchain.totalReserveUsd):null);
  add('Pool age',age(onchain.poolCreatedAt,Date.parse(context.fetchedAt)));
  add('Last hour',`${onchain.buys1h} buys · ${onchain.sells1h} sells · ${onchain.uniqueTraders1h} distinct traders`);
  add('GeckoTerminal score',onchain.gtScore!==null?`${Math.round(onchain.gtScore)} of 100${onchain.gtVerified?' · verified':''}`:null);
  add('Mint more tokens',authority(onchain.mintAuthority,'The creator can','The creator no longer can'));
  add('Freeze accounts',authority(onchain.freezeAuthority,'The creator can','The creator no longer can'));
  add('Holders',onchain.holders!==null?onchain.holders.toLocaleString('en-US'):null);
  add('Top 10 wallets',onchain.top10HoldersPct!==null?`${onchain.top10HoldersPct.toFixed(1)}% of the tokens`:null);
 }
 const updated=new Date(context.fetchedAt).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit'});
 return <Sheet label={`Details of ${asset.symbol}`} title={`${asset.name} (${asset.symbol})`} onClose={onClose}>
  <div className="trading-ctx-sheet">
   <p className="trading-ctx-sheet-lead">What {displayName} is watching, explained simply.</p>
   <Phrases phrases={[...context.phrases.slice(0,2),...(context.checks.length?context.checks:context.phrases.slice(2))]}/>
   {context.moves&&<p className="trading-ctx-moves">{context.moves.text}. This is past data, not advice.</p>}
   <dl className="trading-ctx-facts">{rows.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
   {onchain&&<p className="trading-ctx-mint"><b>Mint</b> <code>{onchain.mint}</code></p>}
   <div className="trading-ctx-links">
    {context.links.coingecko&&<a href={context.links.coingecko} target="_blank" rel="noopener noreferrer">View on CoinGecko<ExternalLink size={16} aria-hidden="true"/></a>}
    {context.links.geckoterminal&&<a href={context.links.geckoterminal} target="_blank" rel="noopener noreferrer">View on GeckoTerminal<ExternalLink size={16} aria-hidden="true"/></a>}
   </div>
   <Attribution onchain={context.attribution.geckoterminal}/>
   <p className="trading-ctx-attribution">Updated at {updated}{context.stale?' (the latest data we have)':''}. Information only, not investment advice.</p>
  </div>
 </Sheet>;
}

/** "What they’re watching": the asset a trading streamer watches, for a viewer who is new to crypto. Renders nothing while the channel watches nothing. */
export function TradingContextCard({login}:{login:string}){
 useStyles();
 const {load,notice,dismiss,retry}=useTradingContext(login),titleId=useId();
 const [open,setOpen]=useState(false);
 if(load.status==='none')return null;
 if(load.status==='loading')return <PhoneGlass className="trading-ctx" aria-busy="true"><div role="status" className="trading-ctx-loading"><p className="trading-ctx-eyebrow">What they’re watching</p><i/><i/><i/><span className="phone-sr-only">Loading data…</span></div></PhoneGlass>;
 if(load.status==='error')return <PhoneGlass className="trading-ctx"><section aria-labelledby={titleId}>
  <p id={titleId} className="trading-ctx-eyebrow">What they’re watching</p>
  <p className="trading-ctx-unavailable" role="alert"><TriangleAlert size={20} aria-hidden="true"/><span>Data not available right now</span></p>
  <button type="button" className="trading-ctx-button" onClick={retry}>Retry</button>
  <Attribution onchain={false}/>
 </section></PhoneGlass>;
 const {payload,outdated}=load,{context}=payload,{asset}=context;
 return <PhoneGlass className="trading-ctx"><section aria-labelledby={titleId} data-asset={assetKey(asset)}>
  <p id={titleId} className="trading-ctx-eyebrow">What they’re watching <span>{payload.displayName}</span></p>
  {notice&&<div className="trading-ctx-notice" role="status"><span>The streamer switched asset: now watching {notice.to} (was {notice.from}).</span><button type="button" onClick={dismiss}>Got it</button></div>}
  <div className="trading-ctx-top">
   <div className="trading-ctx-name"><h2>{asset.name} <span>{asset.symbol}</span></h2><p className="trading-ctx-price" aria-label="Price">{context.priceUsd!==null?formatPriceUsd(context.priceUsd):'No price'}</p></div>
   {context.sparkline&&<Sparkline data={context.sparkline} symbol={asset.symbol}/>}
  </div>
  <ul className="trading-ctx-changes" aria-label="Price change"><Change label="1 h:" value={context.change1hPct}/><Change label="24 h:" value={context.change24hPct}/></ul>
  <Phrases phrases={context.phrases}/>
  {(outdated||context.stale)&&<p className="trading-ctx-unavailable" role="status"><TriangleAlert size={20} aria-hidden="true"/><span>Data not available right now. Showing the latest we have.</span></p>}
  <button type="button" className="trading-ctx-button" onClick={()=>setOpen(true)}>See details <ChevronRight size={18} aria-hidden="true"/></button>
  <Attribution onchain={context.attribution.geckoterminal}/>
  {open&&<Detail context={context} displayName={payload.displayName} onClose={()=>setOpen(false)}/>}
 </section></PhoneGlass>;
}
