import {useCallback,useEffect,useRef,useState} from 'react';
import {MarketComposer} from './proposals-ui.js';
import {Button} from './components/button.js';
import {PhoneGlass} from './components/phone-glass.js';
import {Trophy,X} from 'lucide-react';
import {formatPlot} from '../plot/ui-bridge.js';

type Market={id:string;broadcasterId:string;predictionId:string;operatorManaged?:boolean;title:string|null;twitchStatus:string;chainStatus:string|null;winnerId:string|null;closesAt:string;streamerFee:string|null;options:{id:string;label:string|null;stake:string|null}[]};
const time=(iso:string)=>new Date(iso).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});

/** What the streamer sees for one market: the stage it is in, what happens next and, once settled, who won. */
export function marketStage(m:Pick<Market,'twitchStatus'|'chainStatus'|'winnerId'|'closesAt'|'options'>){
 const winner=m.winnerId?m.options.find(o=>o.id===m.winnerId):undefined,winnerLabel=winner?.label??winner?.id??null;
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
  <div className="phone-market-top"><span className="phone-channel">@{channel}</span><span className="phone-status">{stage.badge}</span></div>
  <h2>{title}</h2>
  <p className="phone-manager-stage" role={stage.pending?'status':undefined}>{!canManage&&m.chainStatus==='locked'&&m.twitchStatus==='locked'?'Bets closed.':stage.note}</p>
  <div className="phone-manager-chain-options" role={choosing?'radiogroup':'list'} aria-label={choosing?'Pick the winning result':settled?'Market result':'Market options'}>{m.options.map(o=>{
   const label=o.label??o.id,stake=o.stake===null?null:`${formatPlot(o.stake)} PLOT`;
   if(choosing)return <label key={o.id} className="phone-manager-chain-option"><input type="radio" name={m.id} value={o.id} checked={winner===o.id} onChange={()=>onWinner(o.id)}/><span>{label}</span>{stake&&<small>{stake}</small>}</label>;
   const won=!!m.winnerId&&o.id===m.winnerId,lost=settled&&!!m.winnerId&&!won;
   const tag=won?(settled?'Winner':'Picked'):lost?'Lost':null;
   return <div key={o.id} role="listitem" className="phone-manager-chain-option phone-manager-result" data-result={won?'won':lost?'lost':undefined}>
    <span className="phone-manager-result-name">{won?<Trophy size={16} aria-hidden="true"/>:lost?<X size={16} aria-hidden="true"/>:null}{label}</span>
    <small>{[tag,stake].filter(Boolean).join(' · ')}</small>
   </div>;
  })}</div>
  {canManage&&settled&&m.streamerFee&&<p className="phone-manager-fee">Your fee: {formatPlot(m.streamerFee)} PLOT</p>}
  {(open||choosing)&&<div className="phone-manager-actions">
   {open&&<Button disabled={busy} onClick={()=>onAction('lock')}>Close bets</Button>}
   {choosing&&<><Button disabled={busy||winner===undefined} onClick={()=>onAction('resolve')}>Confirm winner</Button><Button disabled={busy} onClick={()=>onAction('cancel')}>Cancel and refund</Button></>}
  </div>}
 </article></PhoneGlass>;
}
async function request(path:string,body?:Record<string,unknown>){
 const response=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const data=await response.json();if(!response.ok)throw new Error(data.error??'Could not complete the operation');return data;
}
export function PlotStreamerManager({broadcaster,channel,readOnly=false}:{broadcaster:string;channel:string;readOnly?:boolean}){
 const [markets,setMarkets]=useState<Market[]>([]),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false),[composing,setComposing]=useState(false),[winner,setWinner]=useState<Record<string,string>>({});
 const intent=useRef(new Map<string,string>()),sequence=useRef(0);
 const load=useCallback(async()=>{
  const requestId=++sequence.current;
  try{
   const data=await request(`/api/plot/v1/markets?plotBroadcaster=${encodeURIComponent(broadcaster)}`);
   if(requestId!==sequence.current)return;
   setMarkets((data.markets as Market[]).filter(m=>m.broadcasterId===broadcaster&&m.predictionId.startsWith('plot-')));
   setLoadError('');
  }catch(e){if(requestId===sequence.current)setLoadError((e as Error).message);}
 },[broadcaster]);
 // Refresh faster while an action is on its way to the chain, so the result shows up as soon as it lands.
 const settling=markets.some(m=>marketStage(m).pending);
 useEffect(()=>{void load();const timer=setInterval(()=>void load(),settling?3000:10000);return()=>{sequence.current++;clearInterval(timer);};},[load,settling]);
 const action=async(m:Market,action:'lock'|'resolve'|'cancel')=>{const key=`${m.id}:${action}:${winner[m.id]??''}`;if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());setBusy(true);setError('');try{await request('/api/plot/manage/action',{prediction:m.predictionId,action,requestId:intent.current.get(key),...(action==='resolve'?{winner:winner[m.id]}:{})});await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 return <section className="phone-manager" aria-label={readOnly?'Channel market history':'Streamer console'}><header className="phone-manager-heading"><div><h2>{readOnly?'Market history':'Your channel'}</h2><p>@{channel}</p></div>{!readOnly&&<Button type="button" aria-expanded={composing} aria-controls="plot-market-composer" onClick={()=>setComposing(!composing)}>{composing?'Close form':'Create market'}</Button>}</header>
  {!readOnly&&composing&&<section id="plot-market-composer" className="phone-manager-panel"><MarketComposer mode="create" channelLabel={`@${channel}`} onSubmit={async input=>{const key=JSON.stringify(input);if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());const result=await request('/api/plot/manage/create',{...input,intentId:intent.current.get(key)});intent.current.delete(key);setComposing(false);void load();return result;}}/></section>}
  {(error||loadError)&&<p className="phone-error" role="alert">{error||loadError}</p>}
  <div className="phone-manager-markets">{markets.map(m=><ManagedMarket key={m.id} market={m} channel={channel} readOnly={readOnly} busy={busy} winner={winner[m.id]} onWinner={id=>setWinner({...winner,[m.id]:id})} onAction={kind=>void action(m,kind)}/>)}{!markets.length&&!loadError&&<p className="phone-manager-empty">No markets on this channel yet.</p>}</div>
 </section>;
}
