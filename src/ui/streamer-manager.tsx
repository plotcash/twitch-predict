import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Plus,RefreshCw} from 'lucide-react';
import type {Points} from '../points.js';
import type {AppAccount,AppMarket,AppTheme} from './mobile-app-data.js';
import {UserMarketCard} from './components/user-market-card.js';
import {PhoneGlass} from './components/phone-glass.js';
import {Resolution} from './components/resolution.js';
import {StreamerMarketState} from './components/streamer-market-state.js';
import {Button} from './components/button.js';
import {SettlementAmounts} from './components/settlement-amounts.js';
import {CountingAmount} from './components/counting-amount.js';
import {MarketComposer,ProposalInbox} from './proposals-ui.js';
import {httpProposalsClient} from './proposals-client.js';
import {number} from './points-ui.js';

type ConsoleData=ReturnType<Points['streamerConsole']>;
type Settlement=ReturnType<Points['previewSettlement']>;
const authenticatedFetch:typeof fetch=(url,init)=>{
 const headers=new Headers(init?.headers);headers.set('Authorization',`Bearer ${localStorage.getItem('pointsToken')??''}`);
 return fetch(url,{...init,headers});
};
async function request<T>(path:string,body?:Record<string,unknown>):Promise<T>{
 const response=await authenticatedFetch(path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined);
 const data=await response.json();if(!response.ok)throw new Error(data.error??'No pudimos completar la operación.');return data;
}

export function StreamerManager({account,theme,onRefresh}:{account:AppAccount;theme:AppTheme;onRefresh:()=>Promise<void>}){
 const [data,setData]=useState<ConsoleData>(),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const [selected,setSelected]=useState(account.streamerChannels[0]??''),[composing,setComposing]=useState(false),[view,setView]=useState<'markets'|'proposals'>('markets');
 const mounted=useRef(false),sequence=useRef(0),creationIds=useRef(new Map<string,string>());
 const proposals=useMemo(()=>httpProposalsClient(authenticatedFetch),[]);
 const load=useCallback(async()=>{
  const id=++sequence.current;setLoading(true);
  try{const next=await request<ConsoleData>('/api/streamer/console');if(mounted.current&&id===sequence.current){setData(next);setError('');}}
  catch(e){if(mounted.current&&id===sequence.current)setError((e as Error).message);}
  finally{if(mounted.current&&id===sequence.current)setLoading(false);}
 },[]);
 useEffect(()=>{mounted.current=true;void load();const timer=setInterval(()=>void load(),10000);return()=>{mounted.current=false;sequence.current++;clearInterval(timer);};},[load]);
 const changed=async()=>{await Promise.all([load(),onRefresh()]);};
 const channels=data?.channels??account.streamerChannels;
 const channel=channels.includes(selected)?selected:channels[0]??'';
 const markets=(data?.markets??[]).filter(m=>m.prediction.channel===channel).sort((a,b)=>Date.parse(b.prediction.createdAt)-Date.parse(a.prediction.createdAt));
 return <section className="phone-manager" aria-label="Consola del streamer" aria-busy={loading}>
  <header className="phone-manager-heading"><div><h2>Tu canal</h2>{channels.length>1?<label>Canal<select aria-label="Canal a administrar" value={channel} onChange={e=>{setSelected(e.target.value);setComposing(false);}}>{channels.map(c=><option key={c} value={c}>@{c}</option>)}</select></label>:<p>@{channel}</p>}</div><Button disabled={!channel} aria-expanded={composing} aria-controls="manager-composer" onClick={()=>setComposing(!composing)}><Plus size={16}/>{composing?'Cerrar formulario':'Crear mercado'}</Button></header>
  {composing&&channel&&<section id="manager-composer" className="phone-manager-panel" aria-label="Nuevo mercado"><h2>Nuevo mercado</h2><MarketComposer key={channel} mode="create" channelLabel={`@${channel}`} onSubmit={async input=>{const fingerprint=JSON.stringify([channel,input]);if(!creationIds.current.has(fingerprint))creationIds.current.set(fingerprint,crypto.randomUUID());const result=await request<{id?:string}>('/api/streamer/markets',{...input,channelLogin:channel,intentId:creationIds.current.get(fingerprint)});creationIds.current.delete(fingerprint);setComposing(false);setView('markets');void changed();return result;}}/></section>}
  <div className="phone-manager-toolbar"><div role="group" aria-label="Administrar canal" className="phone-manager-tabs"><button aria-pressed={view==='markets'} onClick={()=>setView('markets')}>Mercados</button><button aria-pressed={view==='proposals'} onClick={()=>setView('proposals')}>Propuestas</button></div><button className="phone-icon-button" aria-label="Actualizar consola" disabled={loading} onClick={()=>void load()}><RefreshCw size={17}/></button></div>
  {error&&<div className="phone-error" role="alert">{error}<button onClick={()=>void load()}>Reintentar</button></div>}
  {!data&&loading&&<p role="status">Cargando mercados…</p>}
  {data&&!channel&&<p className="phone-manager-empty">Ya no tenés canales para administrar.</p>}
  {channel&&view==='proposals'?<ProposalInbox key={channel} client={proposals} channelId={channel} onChanged={()=>void changed()}/>:<>
   <div className="phone-manager-markets">{markets.map(m=><ManagedMarket key={m.key} market={m} account={account} theme={theme} onChanged={changed}/>)}{data&&!markets.length&&<p className="phone-manager-empty">Todavía no hay mercados en este canal. Creá el primero.</p>}</div>
  </>}
 </section>;
}

function ManagedMarket({market:m,account,theme,onChanged}:{market:AppMarket;account:AppAccount;theme:AppTheme;onChanged:()=>Promise<void>}){
 const [winner,setWinner]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [preview,setPreview]=useState<{action:'resolve'|'cancel';winner:string;data:Settlement}>();
 const requests=useRef(new Map<string,string>());
 // A new market state invalidates an older settlement preview, including updates from another device.
 useEffect(()=>{setPreview(undefined);setWinner('');},[m.phase,m.updatedAt]);
 const run=async(action:'lock'|'resolve'|'cancel')=>{
  if(busy)return;setBusy(true);setError('');
  const fingerprint=`${action}:${winner}`;if(!requests.current.has(fingerprint))requests.current.set(fingerprint,crypto.randomUUID());
  try{await request('/api/streamer/action',{key:m.key,action,...(action==='resolve'?{winnerId:winner}:{}),requestId:requests.current.get(fingerprint)});setPreview(undefined);await onChanged();}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 };
 const prepare=async(action:'resolve'|'cancel')=>{
  setBusy(true);setError('');setPreview(undefined);
  try{const data=await request<Settlement>('/api/streamer/preview',{key:m.key,winnerId:action==='cancel'?null:winner});setPreview({action,winner,data});}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 };
 const collect=async()=>{
  if(busy)return;setBusy(true);setError('');
  if(!requests.current.has('claim'))requests.current.set('claim',crypto.randomUUID());
  try{await request('/api/points/claim',{key:m.key,requestId:requests.current.get('claim')});await onChanged();}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 };
 if(['resolved','void'].includes(m.phase)){
  const own=account.bets.filter(b=>b.marketKey===m.key);
  const stake=own.reduce((sum,b)=>sum+b.amount,0),payout=own.reduce((sum,b)=>sum+b.payout,0),pending=own.filter(b=>!b.claimed).reduce((sum,b)=>sum+b.payout,0);
  const credited=account.ledger.filter(entry=>entry.kind==='streamer_fee'&&entry.marketKey===m.key).reduce((sum,entry)=>sum+entry.delta,0);
  const earnings=m.phase==='void'?0:m.fees?.streamer??credited;
  return <div data-streamer-key={m.key} data-phase={m.phase}><PhoneGlass className="phone-market manager-resolution" data-market-phase={m.phase} data-choice-tone={m.phase==='resolved'?'positive':'neutral'}><Resolution title={m.prediction.title} channel={m.prediction.channel} outcomes={m.outcomes} winnerId={m.winnerId} canceled={m.phase==='void'} reason={m.phase==='void'?m.reason:undefined} stake={stake} payout={payout} hit={own.some(b=>b.outcomeId===m.winnerId)} material="count" hideEmptyPersonal resultContent={<StreamerMarketState market={m}/>}><section className="manager-earnings" data-positive={earnings>0} aria-label="Ganancia del streamer"><span>Ganaste</span><p aria-label={`${number(earnings)} pts`}><strong><CountingAmount value={earnings} signed={false}/></strong><span aria-hidden="true">pts</span></p></section>{pending>0&&<Button tone="positive" disabled={busy} onClick={()=>void collect()}>{busy?'Cobrando…':`Cobrar ${number(pending)} pts`}</Button>}{error&&<p role="alert" className="phone-error">{error}</p>}</Resolution></PhoneGlass></div>;
 }
 const canManage=m.source==='plot';
 return <div data-streamer-key={m.key} data-phase={m.phase}><UserMarketCard market={m} theme={theme} management chosenOutcome={m.winnerId??winner} onDetail={()=>{}} onChoose={({outcome})=>{if(!busy&&canManage){setWinner(outcome);setPreview(undefined);setError('');}}}>
  {canManage?<div className="phone-manager-actions">
   {m.phase==='open'?<Button disabled={busy} onClick={()=>void run('lock')}>{busy?'Cerrando…':'Cerrar apuestas'}</Button>:<>
    <Button tone="positive" disabled={busy||!winner} onClick={()=>void prepare('resolve')}>{busy?'Calculando…':'Revisar resultado'}</Button>
    <Button tone="negative" disabled={busy} onClick={()=>void prepare('cancel')}>Cancelar y reembolsar</Button>
   </>}
   {preview&&<section className="phone-manager-confirm" aria-label="Confirmar liquidación">
    <SettlementAmounts streamer={preview.data.phase==='void'?0:preview.data.fees?.streamer??0} winners={preview.data.phase==='void'?preview.data.pool:preview.data.fees?.winners??preview.data.bets.reduce((sum,bet)=>sum+bet.payout,0)} refunded={preview.data.phase==='void'}/>
    <div className="phone-manager-confirm-buttons"><Button tone={preview.action==='cancel'?'negative':'positive'} disabled={busy} onClick={()=>void run(preview.action)}>{busy?'Confirmando…':preview.action==='cancel'?'Confirmar reembolso':preview.data.phase==='void'?'Confirmar anulación':'Confirmar ganador'}</Button><Button disabled={busy} onClick={()=>setPreview(undefined)}>Volver</Button></div>
   </section>}
   {error&&<p role="alert" className="phone-error">{error}</p>}
  </div>:m.source!=='plot'&&<p className="phone-manager-external">El resultado se actualiza desde Twitch.</p>}
 </UserMarketCard></div>;
}
