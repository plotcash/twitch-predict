import {useEffect,useRef,useState,type FormEvent} from 'react';
import {createRoot} from 'react-dom/client';
import type {LolRegion} from '../lol/opgg-mcp.js';

type Channel={login:string;displayName:string};
type RiotAccount={riotId:string;region:LolRegion};
type Candidate=RiotAccount & {level?:number|null;lookalike?:string};
type Discovery={candidates:Candidate[];warning?:string;verification?:Verification};
type StreamDiscovery={status:'no_frame'|'not_visible'|'no_new_frame'|'live_capture_unavailable'|'unavailable';frameId?:string}|{status:'found';name:string;evidence?:string;chat?:string;discovery?:Discovery;warning?:string};
type Settings={accounts:RiotAccount[];autoOpen:boolean;durationSeconds:number};
type Verification={
 stream:{live:boolean;gameId?:string};
 accounts:(RiotAccount & {state:'not_in_game'|'stale'|'participant_missing'|'stream_not_lol'|'upstream_error'|'different_frame_game'|'verified';verified:boolean;champion?:string})[];
 preview?:{dataUrl:string;ageSeconds?:number};
 hint?:{match?:boolean;error?:string;champion?:{value:string;probability?:number}};
 matchedAccount?:RiotAccount;
 ambiguous:boolean;
};
type UnlinkedMarket={channel:string;title:string|null;closesAt:string;state:'retrying'|'ambiguous'|'mismatch'|'canceled';
 failure:{reason:'rejected'|'invalid'|'window'|'config'|'unavailable';status?:number}|null};
const FRAME_INTERVAL_MS=5000;
const LINKS_INTERVAL_MS=30_000;
const failureText:Record<NonNullable<UnlinkedMarket['failure']>['reason'],string>={
 rejected:'Byte rechazó la creación',
 invalid:'Faltan datos del mercado',
 window:'La ventana quedó fuera de rango',
 config:'La configuración de Byte no responde o no coincide',
 unavailable:'Byte o la base no respondieron',
};
function linkText(market:UnlinkedMarket){
 const failure=market.failure?.status===429?'Byte rechazó: se llenó el cupo de mercados por día del partner (429)'
  :market.failure?`${failureText[market.failure.reason]}${market.failure.status?` (${market.failure.status})`:''}`:undefined;
 if(market.state==='ambiguous')return `Byte no confirmó la creación${market.failure?.status?` (${market.failure.status})`:''}. Resolvelo con scripts/byte-ambiguous.ts.`;
 if(market.state==='mismatch')return 'Byte creó un mercado que no coincide. No se vincula.';
 if(market.state==='canceled')return `Cerró sin vincularse y se canceló.${failure?` Último intento: ${failure}.`:''}`;
 return `${failure??'Todavía no se creó en Byte'}. Se reintenta cada 2 min hasta el cierre.`;
}
const linkable=(market:UnlinkedMarket)=>market.state==='retrying'||market.state==='ambiguous';
const clock=(iso:string)=>new Date(iso).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const emptySettings:Settings={accounts:[],autoOpen:false,durationSeconds:60};
const statusText:Record<string,string>={
 pending_chain:'Mercados enviados a creación.',
 not_streaming_lol:'El canal debe estar en vivo en la categoría League of Legends.',
 match_in_progress_or_unknown:'Hay una cuenta en partida o aún no se pudo confirmar su estado.',
 waiting_for_next_ranked:'Ya se crearon mercados. Esperamos el final de la próxima ranked.',
 already_created:'Ya existe una ronda de mercados.',
 changed:'La configuración cambió. Volvé a intentar.',
 disabled:'Primero guardá las cuentas vinculadas.',
 operator_wallet_unavailable:'Falta configurar la wallet de Plot para publicar mercados.',
 upstream_unavailable:'Twitch u OP.GG no responden. Reintentá en un minuto.',
 twitch_channel_changed:'El nombre del canal ahora pertenece a otra cuenta de Twitch.',
};
const liveStatusText:Record<Verification['accounts'][number]['state'],string>={
 not_in_game:'OP.GG: fuera de partida',
 stale:'OP.GG: estado desactualizado',
 participant_missing:'OP.GG: la cuenta no figura en la partida',
 stream_not_lol:'OP.GG: en partida, pero el canal no está transmitiendo LoL',
 upstream_error:'OP.GG: no se pudo consultar el estado',
 different_frame_game:'OP.GG: la partida empezó después de la captura',
 verified:'OP.GG: en partida',
};
const idOf=(account:RiotAccount)=>`${account.region}:${account.riotId.toLowerCase()}`;

async function request<T>(path:string,body?:unknown,method=body===undefined?'GET':'POST',signal?:AbortSignal):Promise<T>{
 const response=await fetch('/api/lol'+path,{method,signal,credentials:'same-origin',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 if(response.status===204)return undefined as T;
 const data=await response.json().catch(()=>({}));
 if(!response.ok&&response.status!==409)throw Object.assign(new Error(data.error??'El operador no está disponible.'),{status:response.status});
 return data as T;
}

function waitForFrame(attemptStarted:number,signal:AbortSignal){
 return new Promise<void>(resolve=>{
  const done=()=>{
   clearTimeout(timer);
   signal.removeEventListener('abort',done);
   resolve();
  };
  const timer=setTimeout(done,Math.max(0,FRAME_INTERVAL_MS-(Date.now()-attemptStarted)));
  signal.addEventListener('abort',done,{once:true});
  if(signal.aborted)done();
 });
}

function Operator(){
 const [channels,setChannels]=useState<Channel[]|null>(null),[channel,setChannel]=useState('');
 const [settings,setSettings]=useState<Settings>(emptySettings),[marketIds,setMarketIds]=useState<string[]>([]);
 const [newChannel,setNewChannel]=useState('');
 const [name,setName]=useState<string>(),[candidates,setCandidates]=useState<Candidate[]>([]);
 const [searchMode,setSearchMode]=useState<'stream'|'manual'>();
 const discovering=searchMode!==undefined;
 const searchAbort=useRef<AbortController>();
 const [searchMessage,setSearchMessage]=useState('');
 const [message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [password,setPassword]=useState('');
 const [verification,setVerification]=useState<Verification>();
 const [links,setLinks]=useState<UnlinkedMarket[]>(),[linksError,setLinksError]=useState('');
 const loadChannels=async()=>setChannels((await request<{channels:Channel[]}>('/channels')).channels);
 function report(failure:unknown){
  if((failure as {status?:number}).status===401)setChannels(null);
  setError(failure instanceof Error?failure.message:'La operación no se pudo completar.');
 }
 async function run(operation:()=>Promise<void>){
  setBusy(true);setError('');setMessage('');
  try{await operation();}catch(failure){report(failure);}finally{setBusy(false);}
 }
 useEffect(()=>{
  void loadChannels().catch(failure=>{if(failure.status!==401)report(failure);});
  return ()=>searchAbort.current?.abort();
 },[]);
 const loggedIn=channels!==null;
 useEffect(()=>{
  if(!loggedIn){setLinks(undefined);setLinksError('');return;}
  let active=true;
  const load=()=>void request<{markets:UnlinkedMarket[]}>('/byte-links').then(
   data=>{if(!active)return;setLinks(data.markets);setLinksError('');},
   failure=>{
    if(!active)return;
    if(failure.status===401){setChannels(null);return;}
    setLinks(undefined);
    setLinksError(failure instanceof Error?failure.message:'El operador no está disponible.');
   });
  load();
  const timer=setInterval(load,LINKS_INTERVAL_MS);
  return ()=>{active=false;clearInterval(timer);};
 },[loggedIn]);
 const pending=links?.filter(linkable).length??0;
 const submitLogin=(event:FormEvent)=>{
  event.preventDefault();
  const value=password;setPassword('');
  void run(async()=>{await request('/session',{password:value});await loadChannels();});
 };
 async function loadChannel(login:string,signal?:AbortSignal){
  setChannel('');setVerification(undefined);setCandidates([]);setSettings(emptySettings);setMarketIds([]);
  if(!login)return;
  const data=await request<{settings:Settings|null;marketIds:string[]}>(`/settings/${login}`,undefined,'GET',signal);
  setChannels(current=>current?.some(item=>item.login===login)?current:[...(current??[]),{login,displayName:login}]);
  setSettings(data.settings??emptySettings);setMarketIds(data.marketIds);setChannel(login);
 }
 function selectChannel(login:string){
  setNewChannel(login);setName(undefined);setSearchMessage('');
  if(login)startDiscovery(login);
  else void run(()=>loadChannel(login));
 }
 function showVerification(result:Verification|undefined){
  setVerification(result);
  const match=result?.matchedAccount;
  if(match)setSettings(previous=>{
   if(previous.accounts.length>=5||previous.accounts.some(item=>idOf(item)===idOf(match)))return previous;
   return {...previous,accounts:[...previous.accounts,{riotId:match.riotId,region:match.region}]};
  });
 }
 function useManualName(){
  searchAbort.current?.abort();
  setName('');
  setSearchMessage('Búsqueda detenida. Escribí el nombre de LoL o el Riot ID.');
 }
 function startDiscovery(login:string,manualName?:string){
  const abort=new AbortController();
  searchAbort.current=abort;
  void run(async()=>{
   setSearchMode(manualName?'manual':'stream');setSearchMessage('');
   setVerification(undefined);setCandidates([]);
   try{
    if(login!==channel)await loadChannel(login,abort.signal);
    if(manualName){
     const result=await request<Discovery>(`/discover/${login}`,{name:manualName},'POST',abort.signal);
     if(abort.signal.aborted)return;
     applyDiscovery(result);
     setSearchMessage(discoveryMessage(result));
     return;
    }
    let liveFrame=false,previousFrame:string|undefined;
    while(!abort.signal.aborted){
     const started=Date.now();
     const result=await request<StreamDiscovery>(`/name-from-stream/${login}`,{liveFrame,previousFrame},'POST',abort.signal);
     if(abort.signal.aborted)return;
     if(result.status==='found'){
      setName(result.discovery?.verification?.matchedAccount?undefined:result.name);
      applyDiscovery(result.discovery);
      setSearchMessage([`Nombre sugerido: ${result.name}.`,result.evidence,
       result.chat?`Texto sugerido del chat del juego: ${result.chat}.`:undefined,
       result.warning??discoveryMessage(result.discovery),
      ].filter(Boolean).join(' '));
      return;
     }
     if(result.status==='not_visible'||result.status==='no_new_frame'||result.status==='live_capture_unavailable'){
      setSearchMessage(result.status==='live_capture_unavailable'
       ?'No pudimos obtener otro fotograma del directo. Reintentando…'
       :`Todavía no pudimos leer el nombre de LoL de @${login}. Buscando otro fotograma…`);
      liveFrame=true;
      previousFrame=result.frameId??previousFrame;
      await waitForFrame(started,abort.signal);
      continue;
     }
     setName('');
     setSearchMessage({
      no_frame:`@${login} no está transmitiendo League of Legends. Podés escribir el nombre a mano.`,
      unavailable:'El lector de nombres no está disponible. Podés escribir el nombre a mano.',
     }[result.status]??'No pudimos completar la búsqueda. Volvé a intentar o escribí el nombre de LoL.');
     return;
    }
   }catch(failure){
    if(abort.signal.aborted)return;
    if((failure as {status?:number}).status===401)throw failure;
    setName(manualName??'');
    setSearchMessage(failure instanceof Error&&'status' in failure
     ?failure.message:'No pudimos completar la búsqueda. Volvé a intentar.');
   }finally{
    setSearchMode(undefined);
    searchAbort.current=undefined;
   }
  });
 }
 function discoveryMessage(result?:Discovery){
  if(!result?.candidates.length)return result?.warning??'No encontramos cuentas en OP.GG para ese nombre.';
  return result.warning??(result.verification?.matchedAccount?'Cuenta confirmada.':'No pudimos confirmar qué cuenta está jugando en el directo.');
 }
 function applyDiscovery(result?:Discovery){
  setCandidates(result?.candidates??[]);
  showVerification(result?.verification);
  if(result?.verification?.matchedAccount)setName(undefined);
 }
 const toggleCandidate=(account:RiotAccount)=>setSettings(previous=>({...previous,accounts:previous.accounts.some(item=>idOf(item)===idOf(account))
  ?previous.accounts.filter(item=>idOf(item)!==idOf(account))
  :previous.accounts.length<5?[...previous.accounts,{riotId:account.riotId,region:account.region}]:previous.accounts,
 }));
 return <main className="lol-page">
  <header className="lol-page-head"><h1>Operador de LoL</h1>{channels&&<button className="lol-button" disabled={busy} onClick={()=>void run(async()=>{await request('/session',undefined,'DELETE');setChannels(null);setChannel('');})}>Salir</button>}</header>
  {error&&<p role="alert" className="lol-error">{error}</p>}
  {message&&<p role="status" className="lol-detail">{message}</p>}
  {!channels?<form className="lol-card" onSubmit={submitLogin}>
   <label htmlFor="lol-password">Contraseña maestra</label>
   <input id="lol-password" type="password" autoComplete="current-password" value={password} onChange={event=>setPassword(event.target.value)} required/>
   <button className="lol-button lol-primary" disabled={busy||!password}>Entrar</button>
  </form>:<div className="lol-list">
   {(links||linksError)&&<section className="lol-card" aria-labelledby="lol-links-title">
    <h2 id="lol-links-title">Vinculación con Byte</h2>
    {linksError?<p role="alert" className="lol-warning"><strong>No se pudo actualizar la vinculación con Byte.</strong> {linksError} Reintentamos en 30 s.</p>
     :!links?.length?<p className="lol-detail">Todos los mercados de las últimas 24 h quedaron vinculados a Byte.</p>:<>
     <p role="alert" className="lol-warning"><strong>Atención: {links.length===1?'1 mercado sin vincular':`${links.length} mercados sin vincular`} a Byte en las últimas 24 h.</strong> {pending?`${pending} todavía ${pending===1?'puede vincularse':'pueden vincularse'} antes del cierre.`:'Ninguno sigue abierto.'}</p>
     <ul className="lol-links">{links.map((market,index)=><li key={index}>
      <span>@{market.channel} · {market.title??'Mercado sin título'}</span>
      <small>{linkText(market)} Cierre {clock(market.closesAt)}.</small>
     </li>)}</ul>
    </>}
   </section>}
   <label className="lol-card">Canal de Twitch<select value={channel} disabled={busy} onChange={event=>selectChannel(event.target.value)}>
    <option value="">Elegí un streamer</option>{channels.map(item=><option key={item.login} value={item.login}>{item.displayName} · @{item.login}</option>)}
   </select>{!channels.length&&<p className="lol-detail">Todavía no hay streamers habilitados para crear mercados.</p>}</label>
   <form className="lol-card" aria-labelledby="lol-search-title" onSubmit={event=>{
    event.preventDefault();
    const login=newChannel.trim().replace(/^@/,'').toLowerCase();
    if(!/^[a-z0-9_]{1,40}$/.test(login)){setSearchMessage('Ingresá el nombre de usuario de Twitch.');return;}
    startDiscovery(login,login===channel?name?.trim():undefined);
   }}>
    <h2 id="lol-search-title">Buscar y verificar un streamer</h2>
    <label htmlFor="lol-new-channel">Usuario de Twitch</label>
    <input id="lol-new-channel" autoCapitalize="none" spellCheck={false} value={newChannel} disabled={busy} onChange={event=>{setNewChannel(event.target.value);setName(undefined);setCandidates([]);setVerification(undefined);setSearchMessage('');}} placeholder="@usuario" required/>
    <p className="lol-search-feedback" role="status">{searchMessage||(discovering?'Consultando Twitch y OP.GG…':'')}</p>
    {name!==undefined&&<>
     <label htmlFor="lol-name">Nombre o Riot ID</label>
     <input id="lol-name" value={name} disabled={busy} onChange={event=>setName(event.target.value)} placeholder="Nombre o Nombre#TAG"/>
    </>}
    <button className="lol-button lol-primary" disabled={busy||!newChannel.trim()}>{discovering?'Buscando y comprobando…':name?.trim()?'Usar nombre ingresado':'Buscar streamer'}</button>
    {searchMode==='stream'&&<button type="button" className="lol-button" onClick={useManualName}>Ingresar nombre a mano</button>}
    {verification&&<div className="lol-verification" aria-live="polite">
     {verification.matchedAccount?<strong>Coincidencia con Gemini: {verification.matchedAccount.riotId} · {verification.hint?.champion?.value}</strong>:
      verification.ambiguous?<strong>Coincidencia ambigua: varias cuentas juegan con {verification.hint?.champion?.value}.</strong>:
      !verification.stream.live||verification.stream.gameId!=='21779'?<strong>El canal no está transmitiendo League of Legends.</strong>:
      verification.hint?.error?<strong>Gemini no pudo analizar la captura.</strong>:
      verification.hint?.champion?.value&&verification.hint.champion.value!=='none'?<strong>Gemini detectó {verification.hint.champion.value}, sin coincidencia confirmada.</strong>:
      verification.accounts.every(account=>account.state==='not_in_game')?<strong>El canal está en vivo. Ninguna de las cuentas consultadas está en partida.</strong>:
      !verification.accounts.some(account=>account.verified)?<strong>No se pudo confirmar una cuenta en partida.</strong>:
      <strong>Coincidencia de campeón sin confirmar.</strong>}
     {!!verification.hint?.match&&verification.hint.champion?.probability!==undefined&&<p>Confianza del campeón: {Math.round(verification.hint.champion.probability*100)} %.</p>}
     {verification.preview&&<figure className="lol-preview"><img src={verification.preview.dataUrl} alt={`Captura del canal @${channel}`}/>{verification.preview.ageSeconds!==undefined&&<figcaption>Captura de hace {verification.preview.ageSeconds} s</figcaption>}</figure>}
    </div>}
    {candidates.map(candidate=>{
     const checked=verification?.accounts.find(account=>idOf(account)===idOf(candidate));
     return <label className="lol-choice" key={idOf(candidate)}>
      <input type="checkbox" disabled={busy} checked={settings.accounts.some(item=>idOf(item)===idOf(candidate))} onChange={()=>toggleCandidate(candidate)}/>
      <span>{candidate.riotId} · {candidate.region}{candidate.level!=null&&` · Nivel ${candidate.level}`}
       {checked&&<small>{liveStatusText[checked.state]}{checked.verified&&checked.champion?` con ${checked.champion}`:''}</small>}
       {candidate.lookalike&&<small>Cuenta similar. Comprobá el Riot ID.</small>}
      </span>
     </label>;
    })}
   </form>
   {channel&&
    <section className="lol-card">
     <h2>Cuentas y automatización</h2>
     {settings.accounts.map(account=><div className="lol-card-head" key={idOf(account)}><span>{account.riotId} · {account.region}</span><button className="lol-button" disabled={busy} onClick={()=>toggleCandidate(account)}>Quitar</button></div>)}
     <label className="lol-choice"><input type="checkbox" checked={settings.autoOpen} onChange={event=>setSettings({...settings,autoOpen:event.target.checked})}/> Crear mercados automáticamente</label>
     <label htmlFor="lol-window">Segundos para apostar</label>
     <input id="lol-window" type="number" min={60} max={1800} value={settings.durationSeconds} onChange={event=>setSettings({...settings,durationSeconds:event.target.valueAsNumber})}/>
     <button className="lol-button lol-primary" disabled={busy||!settings.accounts.length} onClick={()=>void run(async()=>{
      const data=await request<{settings:Settings;marketIds:string[]}>(`/settings/${channel}`,settings);
      setSettings(data.settings);setMarketIds(data.marketIds);setMessage('Configuración guardada.');
     })}>Guardar configuración</button>
     <button className="lol-button" disabled={busy||!settings.accounts.length} onClick={()=>void run(async()=>{
      const data=await request<{status:string;marketIds?:string[]}>(`/create/${channel}`,{});
      if(data.marketIds)setMarketIds(data.marketIds);
      setMessage(statusText[data.status]??'Volvé a intentar para crear los mercados.');
     })}>Crear mercados ahora</button>
     {!!marketIds.length&&<p>Última ronda: {marketIds.length} mercados. <a href={`/app?channel=${encodeURIComponent(channel)}#markets`}>Ver catálogo</a></p>}
    </section>
   }
  </div>}
 </main>;
}
createRoot(document.getElementById('lol-root')!).render(<Operator/>);
