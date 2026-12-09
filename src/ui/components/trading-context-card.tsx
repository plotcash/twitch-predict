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
 if(!hasChange(value))return <li className="trading-ctx-change" data-direction="none"><Minus size={16} aria-hidden="true"/><span><b>{label}</b> sin datos</span></li>;
 const flat=Math.abs(value)<0.005,up=value>0;
 return <li className="trading-ctx-change" data-direction={flat?'flat':up?'up':'down'}>
  {flat?<Minus size={16} aria-hidden="true"/>:up?<ArrowUp size={16} aria-hidden="true"/>:<ArrowDown size={16} aria-hidden="true"/>}
  <span><b>{label}</b> {flat?'sin cambios':`${up?'subió':'bajó'} ${formatPercent(value)}`}</span>
 </li>;
}

function Sparkline({data,symbol}:{data:NonNullable<TradingContext['sparkline']>;symbol:string}){
 const {prices}=data,min=Math.min(...prices),max=Math.max(...prices),span=max-min||1;
 const points=prices.map((price,index)=>`${((index/(prices.length-1))*100).toFixed(2)},${(30-((price-min)/span)*28).toFixed(2)}`).join(' ');
 const trend=prices[prices.length-1]>=prices[0]?'up':'down';
 return <figure className="trading-ctx-spark" data-trend={trend}>
  <svg viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label={`Precio de ${symbol} en las últimas 24 horas, de ${formatPriceUsd(prices[0])} a ${formatPriceUsd(prices[prices.length-1])}`}>
   <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
  </svg>
  <figcaption>Últimas 24 h</figcaption>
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
 return <p className="trading-ctx-attribution">Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener noreferrer">CoinGecko</a>{onchain&&<> · On-chain data provided by <a href="https://www.geckoterminal.com" target="_blank" rel="noopener noreferrer">GeckoTerminal</a></>}</p>;
}

const DAY=24*3_600_000;
function age(iso:string|null,now:number){
 const created=iso?Date.parse(iso):NaN;
 if(!Number.isFinite(created)||created>now)return null;
 const hours=Math.floor((now-created)/3_600_000),days=Math.floor((now-created)/DAY);
 if(days>=365)return `hace ${Math.floor(days/365)} ${Math.floor(days/365)===1?'año':'años'}`;
 if(days>=60)return `hace ${Math.floor(days/30)} meses`;
 if(days>=2)return `hace ${days} días`;
 return hours<1?'hace menos de 1 hora':`hace ${hours} ${hours===1?'hora':'horas'}`;
}
const authority=(value:'yes'|'no'|'unknown'|null,yes:string,no:string)=>value==='yes'?yes:value==='no'?no:'Sin datos';

function Detail({context,displayName,onClose}:{context:TradingContext;displayName:string;onClose:()=>void}){
 const {asset,onchain}=context,rows:[string,string][]=[];
 const add=(label:string,value:string|null)=>{if(value!==null)rows.push([label,value]);};
 add('Precio',context.priceUsd!==null?formatPriceUsd(context.priceUsd):null);
 add('Volumen en 24 h',context.volume24hUsd!==null?formatCompactUsd(context.volume24hUsd):null);
 add('Valor de mercado',context.marketCapUsd!==null?`${formatCompactUsd(context.marketCapUsd)}${context.marketCapRank?` (puesto ${context.marketCapRank})`:''}`:null);
 if(onchain){
  add('Liquidez del pool',`${formatCompactUsd(onchain.poolReserveUsd)} en ${onchain.poolName}${onchain.dex?` (${onchain.dex})`:''}`);
  add('Liquidez total del token',onchain.totalReserveUsd!==null?formatCompactUsd(onchain.totalReserveUsd):null);
  add('Edad del pool',age(onchain.poolCreatedAt,Date.parse(context.fetchedAt)));
  add('Última hora',`${onchain.buys1h} compras · ${onchain.sells1h} ventas · ${onchain.uniqueTraders1h} personas distintas`);
  add('Puntaje GeckoTerminal',onchain.gtScore!==null?`${Math.round(onchain.gtScore)} de 100${onchain.gtVerified?' · verificado':''}`:null);
  add('Emitir más tokens',authority(onchain.mintAuthority,'El creador puede','El creador ya no puede'));
  add('Congelar cuentas',authority(onchain.freezeAuthority,'El creador puede','El creador ya no puede'));
  add('Tenedores',onchain.holders!==null?onchain.holders.toLocaleString('en-US'):null);
  add('10 mayores billeteras',onchain.top10HoldersPct!==null?`${onchain.top10HoldersPct.toFixed(1)}% de los tokens`:null);
 }
 const updated=new Date(context.fetchedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
 return <Sheet label={`Detalle de ${asset.symbol}`} title={`${asset.name} (${asset.symbol})`} onClose={onClose}>
  <div className="trading-ctx-sheet">
   <p className="trading-ctx-sheet-lead">Lo que mira {displayName}, explicado simple.</p>
   <Phrases phrases={[...context.phrases.slice(0,2),...(context.checks.length?context.checks:context.phrases.slice(2))]}/>
   {context.moves&&<p className="trading-ctx-moves">{context.moves.text}. Es un dato del pasado, no un consejo.</p>}
   <dl className="trading-ctx-facts">{rows.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
   {onchain&&<p className="trading-ctx-mint"><b>Mint</b> <code>{onchain.mint}</code></p>}
   <div className="trading-ctx-links">
    {context.links.coingecko&&<a href={context.links.coingecko} target="_blank" rel="noopener noreferrer">Ver en CoinGecko<ExternalLink size={16} aria-hidden="true"/></a>}
    {context.links.geckoterminal&&<a href={context.links.geckoterminal} target="_blank" rel="noopener noreferrer">Ver en GeckoTerminal<ExternalLink size={16} aria-hidden="true"/></a>}
   </div>
   <Attribution onchain={context.attribution.geckoterminal}/>
   <p className="trading-ctx-attribution">Actualizado a las {updated}{context.stale?' (los últimos datos que tenemos)':''}. Es información, no un consejo de inversión.</p>
  </div>
 </Sheet>;
}

/** "Qué está mirando": the asset a trading streamer watches, for a viewer who is new to crypto. Renders nothing while the channel watches nothing. */
export function TradingContextCard({login}:{login:string}){
 useStyles();
 const {load,notice,dismiss,retry}=useTradingContext(login),titleId=useId();
 const [open,setOpen]=useState(false);
 if(load.status==='none')return null;
 if(load.status==='loading')return <PhoneGlass className="trading-ctx" aria-busy="true"><div role="status" className="trading-ctx-loading"><p className="trading-ctx-eyebrow">Qué está mirando</p><i/><i/><i/><span className="phone-sr-only">Cargando datos…</span></div></PhoneGlass>;
 if(load.status==='error')return <PhoneGlass className="trading-ctx"><section aria-labelledby={titleId}>
  <p id={titleId} className="trading-ctx-eyebrow">Qué está mirando</p>
  <p className="trading-ctx-unavailable" role="alert"><TriangleAlert size={20} aria-hidden="true"/><span>Datos no disponibles ahora</span></p>
  <button type="button" className="trading-ctx-button" onClick={retry}>Reintentar</button>
  <Attribution onchain={false}/>
 </section></PhoneGlass>;
 const {payload,outdated}=load,{context}=payload,{asset}=context;
 return <PhoneGlass className="trading-ctx"><section aria-labelledby={titleId} data-asset={assetKey(asset)}>
  <p id={titleId} className="trading-ctx-eyebrow">Qué está mirando <span>{payload.displayName}</span></p>
  {notice&&<div className="trading-ctx-notice" role="status"><span>El streamer cambió de activo: ahora mira {notice.to} (antes, {notice.from}).</span><button type="button" onClick={dismiss}>Entendido</button></div>}
  <div className="trading-ctx-top">
   <div className="trading-ctx-name"><h2>{asset.name} <span>{asset.symbol}</span></h2><p className="trading-ctx-price" aria-label="Precio">{context.priceUsd!==null?formatPriceUsd(context.priceUsd):'Sin precio'}</p></div>
   {context.sparkline&&<Sparkline data={context.sparkline} symbol={asset.symbol}/>}
  </div>
  <ul className="trading-ctx-changes" aria-label="Variación del precio"><Change label="1 h" value={context.change1hPct}/><Change label="24 h" value={context.change24hPct}/></ul>
  <Phrases phrases={context.phrases}/>
  {(outdated||context.stale)&&<p className="trading-ctx-unavailable" role="status"><TriangleAlert size={20} aria-hidden="true"/><span>Datos no disponibles ahora. Mostramos los últimos que tenemos.</span></p>}
  <button type="button" className="trading-ctx-button" onClick={()=>setOpen(true)}>Ver detalle <ChevronRight size={18} aria-hidden="true"/></button>
  <Attribution onchain={context.attribution.geckoterminal}/>
  {open&&<Detail context={context} displayName={payload.displayName} onClose={()=>setOpen(false)}/>}
 </section></PhoneGlass>;
}
