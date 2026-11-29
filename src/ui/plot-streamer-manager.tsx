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
 const intent=useRef(new Map<string,string>());
 const load=useCallback(async()=>{try{const data=await request('/api/plot/v1/markets');setMarkets((data.markets as Market[]).filter(m=>m.broadcasterId===broadcaster&&m.predictionId.startsWith('plot-')));setError('');}catch(e){setError((e as Error).message);}},[broadcaster]);
 useEffect(()=>{void load();const timer=setInterval(()=>void load(),10000);return()=>clearInterval(timer);},[load]);
 const action=async(m:Market,action:'lock'|'resolve'|'cancel')=>{const key=`${m.id}:${action}:${winner[m.id]??''}`;if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());setBusy(true);setError('');try{await request('/api/plot/manage/action',{prediction:m.predictionId,action,requestId:intent.current.get(key),...(action==='resolve'?{winner:winner[m.id]}:{})});await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 return <section className="phone-manager" aria-label="Consola del streamer"><header className="phone-manager-heading"><div><h2>Tu canal</h2><p>@{channel}</p></div><Button onClick={()=>setComposing(!composing)}>{composing?'Cerrar formulario':'Crear mercado'}</Button></header>
  {composing&&<section className="phone-manager-panel"><MarketComposer mode="create" channelLabel={`@${channel}`} onSubmit={async input=>{const key=JSON.stringify(input);if(!intent.current.has(key))intent.current.set(key,crypto.randomUUID());const result=await request('/api/plot/manage/create',{...input,intentId:intent.current.get(key)});intent.current.delete(key);setComposing(false);await load();return result;}}/></section>}
  {error&&<p className="phone-error" role="alert">{error}</p>}
  <div className="phone-manager-markets">{markets.map(m=><PhoneGlass key={m.id} className="phone-market"><article><h3>{m.title??'Mercado'}</h3><p>{m.chainStatus?`Estado en Solana: ${m.chainStatus}`:'Creación pendiente de confirmación'}</p>
   <div role="group" aria-label="Opciones">{m.options.map(o=><label key={o.id}><input type="radio" name={m.id} value={o.id} checked={winner[m.id]===o.id} onChange={()=>setWinner({...winner,[m.id]:o.id})}/>{o.label??o.id}</label>)}</div>
   {m.twitchStatus==='open'&&m.chainStatus==='open'&&<Button disabled={busy} onClick={()=>void action(m,'lock')}>Cerrar apuestas</Button>}
   {m.twitchStatus==='locked'&&m.chainStatus==='locked'&&<><Button disabled={busy||winner[m.id]===undefined} onClick={()=>void action(m,'resolve')}>Confirmar ganador</Button><Button disabled={busy} onClick={()=>void action(m,'cancel')}>Cancelar y reembolsar</Button></>}
   {m.twitchStatus!==m.chainStatus&&<p role="status">Operación pendiente de confirmación en Solana.</p>}
  </article></PhoneGlass>)}{!markets.length&&!error&&<p className="phone-manager-empty">Todavía no hay mercados en este canal.</p>}</div>
 </section>;
}
