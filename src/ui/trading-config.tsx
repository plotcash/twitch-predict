import {useEffect,useId,useState,type FormEvent} from 'react';
import {ArrowDown,ArrowUp,TriangleAlert} from 'lucide-react';
import type {TradingAssetRef,TradingCandidate,TradingChannel,TradingSettings} from '../cloud/trading-channels.js';
import type {PoolRejection} from '../trading/stats.js';
import type {TradingTemplate} from '../trading/types.js';
import {apiRequest} from './lib/session.js';
import {useMarketProvider} from './use-market-provider.js';

export type TradingApi={
 search(query:string):Promise<{candidates:TradingCandidate[];partial:boolean}>;
 setAsset(ref:TradingAssetRef):Promise<{channel:TradingChannel}>;
 saveSettings(settings:TradingSettings,revision:number):Promise<{channel:TradingChannel}>;
 /** The channel as saved now, after someone else changed it (409). */
 reload():Promise<{channel:TradingChannel}>;
};

const TEMPLATES:{id:TradingTemplate;label:string;detail:string}[]=[
 {id:'direction',label:'Up or down',detail:'Does the price end above where the window started?'},
 {id:'move',label:'Big move',detail:'Does the price move more than its usual 15-minute swing, either way?'},
 {id:'momentum',label:'Momentum',detail:'After a sharp move, does the price keep going?'},
];
const SOURCE_TEXT={operator:'Set by the operator',streamer:'Set by the streamer',chat:'Set from chat'} as const;
const REJECTION_TEXT:Record<PoolRejection,string>={
 no_price:'no price',
 price_deviation:'price more than 1% off',
 few_trades:'fewer than 30 trades in the last hour',
 few_traders:'fewer than 10 traders in the last hour',
 low_volume:'less than $10K traded in the last hour',
 unconfirmed_price:'no second active pool within 1%',
};
const DEX_NAMES:Record<string,string>={orca:'Orca',raydium:'Raydium','raydium-clmm':'Raydium CLMM','raydium-cpmm':'Raydium CPMM',meteora:'Meteora','meteora-damm-v2':'Meteora DAMM',pumpswap:'PumpSwap',lifinity:'Lifinity',phoenix:'Phoenix'};

const compactUsd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:1});
export function formatPrice(value:number|null){
 if(value===null)return 'No price';
 return value>=1?value.toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2})
  :value.toLocaleString('en-US',{style:'currency',currency:'USD',maximumSignificantDigits:4});
}
export function formatChange(value:number|null){
 if(value===null)return 'No 24 h change';
 const rounded=Math.abs(value).toFixed(2);
 return rounded==='0.00'?'Flat (0.00%) in 24 h':`${value>0?'Up':'Down'} ${rounded}% in 24 h`;
}
function Change({value}:{value:number|null}){
 const Arrow=value===null||Math.abs(value).toFixed(2)==='0.00'?null:value>0?ArrowUp:ArrowDown;
 return <span className="trading-change">{Arrow&&<Arrow size={14} aria-hidden="true"/>}{formatChange(value)}</span>;
}
const dexName=(dex:string|null)=>dex?DEX_NAMES[dex]??dex:'an unknown DEX';
function liquidityText(candidate:TradingCandidate){
 const liquidity=candidate.liquidity;
 if(!liquidity)return '';
 if(liquidity.kind==='market')return [liquidity.volume24hUsd!==null&&`${compactUsd.format(liquidity.volume24hUsd)} traded in 24 h`,liquidity.marketCapUsd!==null&&`market cap ${compactUsd.format(liquidity.marketCapUsd)}`].filter(Boolean).join(' · ');
 return `${liquidity.poolName} on ${dexName(liquidity.dex)} · ${compactUsd.format(liquidity.reserveUsd)} liquidity · ${liquidity.uniqueTraders1h} traders in 1 h`;
}
function unavailableText(candidate:TradingCandidate){
 const problem=candidate.unavailable;
 if(!problem)return '';
 if(problem.reason==='no_price')return 'Can’t pick it: there is no current price.';
 const counts=Object.entries(problem.rejected??{}) as [PoolRejection,number][];
 if(!counts.length)return 'Can’t pick it: no Solana pool trades it.';
 return `Can’t pick it: no pool is safe to price it. Pools checked: ${counts.map(([reason,count])=>`${count} with ${REJECTION_TEXT[reason]}`).join(', ')}.`;
}
const kindText=(kind:'coin'|'solana_token')=>kind==='coin'?'Coin · CoinGecko price':'Solana token · DEX pool price';
const time=(iso:string)=>new Date(iso).toLocaleString('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

function Attribution({onchain}:{onchain?:boolean}){
 return <p className="trading-attribution">Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener noreferrer">CoinGecko</a>{onchain&&<>. On-chain data provided by <a href="https://www.geckoterminal.com" target="_blank" rel="noopener noreferrer">GeckoTerminal</a></>}.</p>;
}

/** The asset a channel is watching, the search to change it and the rules for automatic markets. */
export function TradingConfig({channel,api,onChannel}:{channel:TradingChannel;api:TradingApi;onChannel:(channel:TradingChannel)=>void}){
 const id=useId();
 const [query,setQuery]=useState(''),[results,setResults]=useState<{candidates:TradingCandidate[];partial:boolean;query:string}>();
 const [settings,setSettings]=useState<TradingSettings>(channel.settings),[dirty,setDirty]=useState(false);
 const [busy,setBusy]=useState<''|'search'|'asset'|'settings'>(''),[error,setError]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{setSettings(channel.settings);setDirty(false);},[channel.login]);
 // Picking an asset also bumps the revision: rules the person is still editing stay as they are.
 useEffect(()=>{if(!dirty)setSettings(channel.settings);},[channel.revision]);
 const edit=(update:(current:TradingSettings)=>TradingSettings)=>{setSettings(update);setDirty(true);};
 const run=async(kind:'search'|'asset'|'settings',work:()=>Promise<void>)=>{
  setBusy(kind);setError('');setMessage('');
  try{await work();}catch(problem){setError(problem instanceof Error?problem.message:'Could not complete the operation.');}finally{setBusy('');}
 };
 const submitSearch=(event:FormEvent)=>{
  event.preventDefault();
  const value=query.trim();if(!value)return;
  void run('search',async()=>{setResults(undefined);const found=await api.search(value);setResults({...found,query:value});});
 };
 const pick=(candidate:TradingCandidate)=>void run('asset',async()=>{
  const {channel:saved}=await api.setAsset(candidate.ref);
  onChannel(saved);setResults(undefined);setQuery('');setMessage(`Now watching ${candidate.symbol}.`);
 });
 const toggleTemplate=(template:TradingTemplate,on:boolean)=>edit(current=>({...current,templates:on?TEMPLATES.map(entry=>entry.id).filter(entry=>entry===template||current.templates.includes(entry)):current.templates.filter(entry=>entry!==template)}));
 const save=(event:FormEvent)=>{
  event.preventDefault();
  void run('settings',async()=>{
   try{
    const {channel:saved}=await api.saveSettings(settings,channel.revision);
    onChannel(saved);setDirty(false);setSettings(saved.settings);setMessage('Trading rules saved.');
   }catch(problem){
    if((problem as {status?:number}).status!==409)throw problem;
    onChannel((await api.reload()).channel);
    throw new Error('Someone else changed this channel. We loaded the latest version and kept your edits: save again to apply them.',{cause:problem});
   }
  });
 };
 const asset=channel.asset;
 return <div className="trading-config">
  <div className="trading-current" aria-labelledby={`${id}-current`}>
   <h3 id={`${id}-current`}>Watching now</h3>
   {asset?<>
    <p className="trading-asset"><strong>{asset.symbol}</strong> <span>{asset.name}</span></p>
    <p className="trading-muted">{kindText(asset.kind)}{asset.kind==='solana_token'&&<> · pool <code>{asset.pool.slice(0,4)}…{asset.pool.slice(-4)}</code></>}</p>
    {channel.assetSource&&channel.assetUpdatedAt&&<p className="trading-muted">{SOURCE_TEXT[channel.assetSource]} · {time(channel.assetUpdatedAt)}</p>}
   </>:<p className="trading-muted">No asset yet. Search for the coin or token on stream so viewers see its data and markets can open.</p>}
  </div>
  <form className="trading-search" role="search" aria-label="Search for an asset" onSubmit={submitSearch}>
   <label htmlFor={`${id}-query`}>Name, symbol or Solana mint</label>
   <div className="trading-search-row">
    <input id={`${id}-query`} type="search" inputMode="search" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={64} placeholder="SOL, Bonk, or a mint address" value={query} onChange={event=>setQuery(event.target.value)}/>
    <button type="submit" className="trading-button trading-primary" disabled={!!busy||!query.trim()}>{busy==='search'?'Searching…':'Search'}</button>
   </div>
  </form>
  {(error||message)&&<p className={error?'trading-error':'trading-status'} role={error?'alert':'status'}>{error||message}</p>}
  {results&&<section className="trading-results" aria-label={`Results for ${results.query}`}>
   {!results.candidates.length?<p className="trading-muted" role="status">Nothing found for “{results.query}”. Try the symbol or paste the mint address.</p>:<ul>
    {results.candidates.map(candidate=>{
     const key=candidate.ref.kind==='coin'?candidate.ref.coingeckoId:candidate.ref.mint;
     return <li key={`${candidate.ref.kind}:${key}`} className="trading-candidate" data-available={candidate.asset?'true':'false'}>
      <div className="trading-candidate-head"><strong>{candidate.symbol}</strong><span>{candidate.name}</span></div>
      <p className="trading-muted">{kindText(candidate.ref.kind)}{candidate.marketCapRank?` · rank #${candidate.marketCapRank}`:''}</p>
      <p className="trading-price"><span>{formatPrice(candidate.priceUsd)}</span>{candidate.ref.kind==='coin'&&<Change value={candidate.change24hPct}/>}</p>
      {candidate.liquidity&&<p className="trading-muted">{liquidityText(candidate)}</p>}
      {candidate.asset?<button type="button" className="trading-button trading-primary" disabled={!!busy} onClick={()=>pick(candidate)}>{busy==='asset'?'Saving…':`Watch ${candidate.symbol}`}</button>
       :<p className="trading-unavailable"><TriangleAlert size={16} aria-hidden="true"/><span>{unavailableText(candidate)}</span></p>}
     </li>;
    })}
   </ul>}
   {results.partial&&<p className="trading-muted">Some sources did not answer, so the list may be incomplete.</p>}
   <Attribution onchain/>
  </section>}
  <form className="trading-settings" aria-labelledby={`${id}-rules`} onSubmit={save}>
   <h3 id={`${id}-rules`}>Automatic markets</h3>
   <label className="trading-check"><input type="checkbox" checked={settings.autoOpen} onChange={event=>{const autoOpen=event.target.checked;edit(current=>({...current,autoOpen}));}}/><span>Open markets automatically while live</span></label>
   <fieldset>
    <legend>Market types</legend>
    {TEMPLATES.map(template=><label key={template.id} className="trading-check"><input type="checkbox" checked={settings.templates.includes(template.id)} disabled={settings.templates.length===1&&settings.templates.includes(template.id)} onChange={event=>toggleTemplate(template.id,event.target.checked)}/><span>{template.label}<small>{template.detail}</small></span></label>)}
   </fieldset>
   <div className="trading-fields">
    <div><label htmlFor={`${id}-window`}>Window</label><select id={`${id}-window`} value={settings.windowMinutes} onChange={event=>{const windowMinutes=Number(event.target.value) as TradingSettings['windowMinutes'];edit(current=>({...current,windowMinutes}));}}>{[15,30,60].map(minutes=><option key={minutes} value={minutes}>{minutes} min</option>)}</select></div>
    <div><label htmlFor={`${id}-cadence`}>Every</label><select id={`${id}-cadence`} value={settings.cadenceMinutes} onChange={event=>{const cadenceMinutes=Number(event.target.value);edit(current=>({...current,cadenceMinutes}));}}>{[...new Set([5,10,15,20,30,45,60,90,120,settings.cadenceMinutes])].sort((a,b)=>a-b).map(minutes=><option key={minutes} value={minutes}>{minutes} min</option>)}</select></div>
    <div><label htmlFor={`${id}-bet`}>Bets open</label><select id={`${id}-bet`} value={settings.betSeconds} onChange={event=>{const betSeconds=Number(event.target.value);edit(current=>({...current,betSeconds}));}}>{[...new Set([60,90,120,180,240,300,settings.betSeconds])].sort((a,b)=>a-b).map(seconds=><option key={seconds} value={seconds}>{seconds%60?`${seconds} s`:`${seconds/60} min`}</option>)}</select></div>
   </div>
   <p className="trading-muted">Markets only open while the channel is live. Bets close before the window starts, so nobody bets knowing the start price.</p>
   {dirty&&<p className="trading-muted" role="status">Unsaved changes.</p>}
   <button type="submit" className="trading-button trading-primary" disabled={!!busy}>{busy==='settings'?'Saving…':'Save rules'}</button>
  </form>
 </div>;
}

const streamerApi:TradingApi={
 search:query=>apiRequest(`/api/trading/streamer/search?q=${encodeURIComponent(query)}`,undefined,{timeoutMs:30000,fallback:'Could not search right now.'}),
 setAsset:ref=>apiRequest('/api/trading/streamer/asset',{ref},{timeoutMs:30000,fallback:'Could not save the asset.'}),
 saveSettings:(settings,revision)=>apiRequest('/api/trading/streamer/settings',{settings,revision},{fallback:'Could not save the rules.'}),
 reload:()=>apiRequest('/api/trading/streamer/channel',undefined,{fallback:'Could not load the channel.'}),
};

function useTradingStyles(){
 useEffect(()=>{
  if(document.querySelector('link[data-trading-styles]'))return;
  const link=document.createElement('link');link.rel='stylesheet';link.href='/trading.css';link.dataset.tradingStyles='true';
  document.head.append(link);
 },[]);
}

/** The streamer's own trading setup. Renders nothing, and asks nothing, unless the config says trading is on. */
export function TradingStreamerSection(){
 const {config}=useMarketProvider();
 const enabled=(config as {trading?:boolean}|undefined)?.trading===true;
 const [channel,setChannel]=useState<TradingChannel|null>();
 useEffect(()=>{
  if(!enabled)return;
  let active=true;
  streamerApi.reload().then(data=>{if(active)setChannel(data.channel);},()=>{if(active)setChannel(null);});
  return()=>{active=false;};
 },[enabled]);
 if(!enabled||!channel)return null;
 return <TradingStreamerPanel channel={channel} onChannel={setChannel}/>;
}
function TradingStreamerPanel({channel,onChannel}:{channel:TradingChannel;onChannel:(channel:TradingChannel)=>void}){
 useTradingStyles();
 return <section className="phone-share trading-section" aria-labelledby="trading-streamer-title">
  <h2 id="trading-streamer-title">Trading</h2>
  <p className="trading-muted">Tell viewers which coin or token you are watching. Plot shows them its live data and opens prediction markets on it.</p>
  <TradingConfig channel={channel} api={streamerApi} onChannel={onChannel}/>
 </section>;
}
