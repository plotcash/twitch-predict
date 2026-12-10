import {useCallback,useEffect,useRef,useState} from 'react';
import {MarketComposer} from './proposals-ui.js';
import {Button} from './components/button.js';
import {MarketHead} from './components/market-head.js';
import {BusyNote,ErrorState,MarketSkeletons} from './components/list-state.js';
import {PhoneGlass} from './components/phone-glass.js';
import {Trophy,X} from 'lucide-react';
import {formatPlot} from '../plot/ui-bridge.js';
import type {Asset} from '../markets/provider.js';
import type {PlotTrading} from '../plot/plot-read-client.js';
import {TradingBadge} from './components/trading-badge.js';
import {tradingSourceLabel,utcTime} from './components/trading-evidence.js';
import {formatAssetAmount} from '../markets/amount.js';
import {apiRequest as request} from './lib/session.js';
import {poll} from './lib/poll.js';

type Market={id:string;broadcasterId:string;predictionId:string;operatorManaged?:boolean;title:string|null;twitchStatus:string;chainStatus:string|null;winnerId:string|null;closesAt:string;streamerFee:string|null;options:{id:string;label:string|null;stake:string|null}[];asset?:Asset;trading?:PlotTrading|null};
/** Pool label of one option in the market's asset (Byte pools are USDC); PLOT, as before, when the market has no asset. */
export function optionStakeLabel(stake:string|null,asset:Asset|undefined){
 if(stake===null)return null;
 if(!asset)return `${formatPlot(stake)} PLOT`;
 return `${/^\d+$/.test(stake)?formatAssetAmount(stake,asset):stake} ${asset.symbol}`;
}
const time=(iso:string)=>new Date(iso).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});

/** What the streamer sees for one market: the stage it is in, what happens next and, once settled, who won. */
export function marketStage(m:Pick<Market,'twitchStatus'|'chainStatus'|'winnerId'|'closesAt'|'options'>){
 const winner=m.winnerId?m.options.find(o=>o.id===m.winnerId):undefined,winnerLabel=winner?.label??winner?.id??null;
 // Without a provider link a market can only be created until it closes; after that (or once canceled) it never will be.
 if(m.chainStatus===null&&(m.twitchStatus==='canceled'||Date.parse(m.closesAt)<=Date.now()))return {badge:'Not created',note:'This market was not created.',pending:false};
 if(m.chainStatus===null)return {badge:'Creating',note:'Creating the market on Solana…',pending:true};
 if(m.chainStatus==='resolved')return {badge:'Resolved',note:winnerLabel?`Winner: ${winnerLabel}`:'Resolved',pending:false};
 if(m.chainStatus==='canceled')return {badge:'Canceled',note:'Canceled · every bet was refunded',pending:false};
 if(m.twitchStatus==='canceled')return {badge:'Canceling',note:'Canceling and refunding every bet…',pending:true};
 if(m.twitchStatus==='resolved')return {badge:'Settling',note:Date.parse(m.closesAt)>Date.now()?`Winner picked: ${winnerLabel}. Pays out after ${time(m.closesAt)}, when the betting window ends.`:`Winner picked: ${winnerLabel}. Paying out…`,pending:true};
 if(m.chainStatus==='locked')return {badge:'Bets closed',note:'Bets closed. Pick the winning result.',pending:false};
 if(m.twitchStatus==='locked')return {badge:'Closing',note:'Closing bets…',pending:true};
 return {badge:'Bets open',note:`Bets close at ${time(m.closesAt)}`,pending:false};
}

function ManagedMarket({market:m,channel,busy,winner,onWinner,onAction,readOnly}:{market:Market;channel:string;busy:boolean;readOnly:boolean;winner?:string;onWinner:(id:string)=>void;onAction:(kind:'lock'|'resolve'|'cancel')=>void}){
 const canManage=!readOnly&&!m.operatorManaged;
 const stage=marketStage(m),open=canManage&&m.twitchStatus==='open'&&m.chainStatus==='open',choosing=canManage&&m.twitchStatus==='locked'&&m.chainStatus==='locked',settled=m.chainStatus==='resolved',title=m.title??'Market';
 return <PhoneGlass className="phone-market phone-manager-chain-market" data-stage={stage.badge}><article aria-label={`${title}: ${stage.badge}`}>
  <MarketHead channel={channel} status={stage.badge} avatar={false}/>
  {m.trading?<div className="phone-market-title-row"><TradingBadge symbol={m.trading.asset.symbol} template={m.trading.template}/><h2>{title}</h2></div>:<h2>{title}</h2>}
  {stage.pending?<BusyNote className="phone-manager-stage">{stage.note}</BusyNote>:<p className="phone-manager-stage">{!canManage&&m.chainStatus==='locked'&&m.twitchStatus==='locked'?(m.trading?`Bets closed. Plot decides it from ${tradingSourceLabel(m.trading)} prices after ${utcTime(m.trading.windowEnd)}.`:'Bets closed.'):stage.note}</p>}
  <div className="phone-manager-chain-options" role={choosing?'radiogroup':'list'} aria-label={choosing?'Pick the winning result':settled?'Market result':'Market options'}>{m.options.map(o=>{
   const label=o.label??o.id,stake=optionStakeLabel(o.stake??null,m.asset);
   if(choosing)return <label key={o.id} className="phone-manager-chain-option"><input type="radio" name={m.id} value={o.id} checked={winner===o.id} onChange={()=>onWinner(o.id)}/><span>{label}</span>{stake&&<small>{stake}</small>}</label>;
   const won=m.chainStatus!=='canceled'&&!!m.winnerId&&o.id===m.winnerId,lost=settled&&!!m.winnerId&&!won;
   const tag=won?(settled?'Winner':'Picked'):lost?'Lost':null;
   return <div key={o.id} role="listitem" className="phone-manager-chain-option phone-manager-result" data-result={won?'won':lost?'lost':undefined}>
    <span className="phone-manager-result-name">{won?<Trophy size={16} aria-hidden="true"/>:lost?<X size={16} aria-hidden="true"/>:null}{label}</span>
    <small>{tag}{tag&&stake?' · ':''}{stake&&<span className="phone-manager-stake">{stake}</span>}</small>
   </div>;
  })}</div>
  {canManage&&settled&&m.streamerFee&&<p className="phone-manager-fee">Your fee: {optionStakeLabel(m.streamerFee,m.asset)}</p>}
  {(open||choosing)&&<div className="phone-manager-actions">
   {open&&<Button disabled={busy} onClick={()=>onAction('lock')}>Close bets</Button>}
   {choosing&&<><Button disabled={busy||winner===undefined} onClick={()=>onAction('resolve')}>Confirm winner</Button><Button disabled={busy} onClick={()=>onAction('cancel')}>Cancel and refund</Button></>}
  </div>}
 </article></PhoneGlass>;
}
export function PlotStreamerManager({broadcaster,channel,readOnly=false}:{broadcaster:string;channel:string;readOnly?:boolean}){
 const [markets,setMarkets]=useState<Market[]>([]),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false),[composing,setComposing]=useState(false),[winner,setWinner]=useState<Record<string,string>>({});
 const intent=useRef(new Map<string,string>()),sequence=useRef(0);
 const load=useCallback(async()=>{
  const requestId=++sequence.current;
  try{
   const data=await request<{markets:Market[]}>(`/api/plot/v1/markets?plotBroadcaster=${encodeURIComponent(broadcaster)}`);
   if(requestId!==sequence.current)return;
   setMarkets(data.markets.filter(m=>m.broadcasterId===broadcaster&&m.predictionId.startsWith('plot-')));
   setLoaded(true);setLoadError('');
  }catch(e){if(requestId===sequence.current)setLoadError((e as Error).message);}
 },[broadcaster]);
 // Refresh faster while an action is on its way to the chain, so the result shows up as soon as it lands.
 const settling=markets.some(m=>marketStage(m).pending);
 useEffect(()=>{const stop=poll(load,()=>settling?3000:10000);return()=>{sequence.current++;stop();};},[load,settling]);
 const action=async(m:Market,action:'lock'|'resolve'|'cancel')=>{const key=`${m.id}:${action}:${winner[m.id]??''}`;if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());setBusy(true);setError('');try{await request('/api/plot/manage/action',{prediction:m.predictionId,action,requestId:intent.current.get(key),...(action==='resolve'?{winner:winner[m.id]}:{})});await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 return <section className="phone-manager" aria-label={readOnly?'Channel market history':'Streamer console'}><header className="phone-manager-heading"><div><h2>{readOnly?'Market history':'Your channel'}</h2><p>@{channel}</p></div>{!readOnly&&<Button type="button" aria-expanded={composing} aria-controls="plot-market-composer" onClick={()=>setComposing(!composing)}>{composing?'Close form':'Create market'}</Button>}</header>
  {!readOnly&&composing&&<section id="plot-market-composer" className="phone-manager-panel"><MarketComposer mode="create" channelLabel={`@${channel}`} onSubmit={async input=>{const key=JSON.stringify(input);if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());const result=await request<{id?:string}>('/api/plot/manage/create',{...input,intentId:intent.current.get(key)});intent.current.delete(key);setComposing(false);void load();return result;}}/></section>}
  {(error||loadError)&&<ErrorState>{error||loadError}</ErrorState>}
  <div className="phone-manager-markets">{markets.map(m=><ManagedMarket key={m.id} market={m} channel={channel} readOnly={readOnly} busy={busy} winner={winner[m.id]} onWinner={id=>setWinner({...winner,[m.id]:id})} onAction={kind=>void action(m,kind)}/>)}{!loaded&&!loadError&&<MarketSkeletons/>}{loaded&&!markets.length&&!loadError&&<p className="phone-manager-empty">No markets on this channel yet.</p>}</div>
 </section>;
}
