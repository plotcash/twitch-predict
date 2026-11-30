import {useCallback,useEffect,useRef,useState} from 'react';
import {MarketComposer} from './proposals-ui.js';
import {Button} from './components/button.js';
import {PhoneGlass} from './components/phone-glass.js';

type Market={id:string;broadcasterId:string;predictionId:string;title:string|null;twitchStatus:string;chainStatus:string|null;options:{id:string;label:string|null}[]};
async function request(path:string,body?:Record<string,unknown>){
 const response=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const data=await response.json();if(!response.ok)throw new Error(data.error??'No se pudo completar la operación');return data;
}
export function PlotStreamerManager({broadcaster,channel}:{broadcaster:string;channel:string}){
 const [markets,setMarkets]=useState<Market[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[composing,setComposing]=useState(false),[winner,setWinner]=useState<Record<string,string>>({});
 const intent=useRef(new Map<string,string>()),sequence=useRef(0);
 const load=useCallback(async()=>{
  const requestId=++sequence.current;
  try{
   const data=await request(`/api/plot/v1/markets?plotBroadcaster=${encodeURIComponent(broadcaster)}`);
   if(requestId!==sequence.current)return;
   setMarkets((data.markets as Market[]).filter(m=>m.broadcasterId===broadcaster&&m.predictionId.startsWith('plot-')));
   setError('');
  }catch(e){if(requestId===sequence.current)setError((e as Error).message);}
 },[broadcaster]);
 useEffect(()=>{void load();const timer=setInterval(()=>void load(),10000);return()=>{sequence.current++;clearInterval(timer);};},[load]);
 const action=async(m:Market,action:'lock'|'resolve'|'cancel')=>{const key=`${m.id}:${action}:${winner[m.id]??''}`;if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());setBusy(true);setError('');try{await request('/api/plot/manage/action',{prediction:m.predictionId,action,requestId:intent.current.get(key),...(action==='resolve'?{winner:winner[m.id]}:{})});await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 return <section className="phone-manager" aria-label="Consola del streamer"><header className="phone-manager-heading"><div><h2>Tu canal</h2><p>@{channel}</p></div><Button type="button" aria-expanded={composing} aria-controls="plot-market-composer" onClick={()=>setComposing(!composing)}>{composing?'Close form':'Create market'}</Button></header>
  {composing&&<section id="plot-market-composer" className="phone-manager-panel"><MarketComposer mode="create" channelLabel={`@${channel}`} onSubmit={async input=>{const key=JSON.stringify(input);if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());const result=await request('/api/plot/manage/create',{...input,intentId:intent.current.get(key)});intent.current.delete(key);setComposing(false);void load();return result;}}/></section>}
  {error&&<p className="phone-error" role="alert">{error}</p>}
  <div className="phone-manager-markets">{markets.map(m=><PhoneGlass key={m.id} className="phone-market phone-manager-chain-market"><article><div className="phone-market-top"><span className="phone-channel">@{channel}</span><span className="phone-status">{m.chainStatus==='open'?'Apuestas abiertas':m.chainStatus==='locked'?'Esperando resultado':m.chainStatus==='resolved'?'Resuelto':m.chainStatus==='canceled'?'Cancelado':'Confirmando'}</span></div><h2>{m.title??'Mercado'}</h2>
   <div className="phone-manager-chain-options" role="group" aria-label={m.chainStatus==='locked'?'Elegir resultado ganador':'Opciones del mercado'}>{m.options.map(o=>m.twitchStatus==='locked'&&m.chainStatus==='locked'?<label key={o.id} className="phone-manager-chain-option"><input type="radio" name={m.id} value={o.id} checked={winner[m.id]===o.id} onChange={()=>setWinner({...winner,[m.id]:o.id})}/><span>{o.label??o.id}</span></label>:<div key={o.id} className="phone-manager-chain-option">{o.label??o.id}</div>)}</div><div className="phone-manager-actions">
   {m.twitchStatus==='open'&&m.chainStatus==='open'&&<Button disabled={busy} onClick={()=>void action(m,'lock')}>Close bets</Button>}
   {m.twitchStatus==='locked'&&m.chainStatus==='locked'&&<><Button disabled={busy||winner[m.id]===undefined} onClick={()=>void action(m,'resolve')}>Confirm winner</Button><Button disabled={busy} onClick={()=>void action(m,'cancel')}>Cancel and refund</Button></>}
   {m.twitchStatus!==m.chainStatus&&<p role="status">Transaction awaiting Solana confirmation.</p>}
  </div></article></PhoneGlass>)}{!markets.length&&!error&&<p className="phone-manager-empty">No markets on this channel yet.</p>}</div>
 </section>;
}
