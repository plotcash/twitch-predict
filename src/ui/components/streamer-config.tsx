import {PhantomHandoff} from './phantom-handoff.js';
import {useBettingMode,BettingModeLabel,BettingModeNotice} from './betting-mode.js';
import {useEffect,useState} from 'react';
import {ArrowRight,Check,Loader2,Share2,Download,Link2,MonitorSmartphone} from 'lucide-react';
import {Button} from './button.js';
import {drawQr} from '../streamer-page.js';

/** Share tools for the linked channel: /join link, QR PNG for OBS and the OBS source URL. */
export function StreamerTools({login}:{login:string}){
 const origin=location.origin;
 const copy=async(value:string,label:string)=>{try{await navigator.clipboard.writeText(value);}catch{window.prompt(`Copiá ${label}:`,value);}};
 const downloadQr=async()=>{
  const canvas=document.createElement('canvas');
  await drawQr(canvas,`${origin}/s/twitch/${login}`);
  const link=document.createElement('a');link.download=`plot-qr-${login}.png`;link.href=canvas.toDataURL('image/png');link.click();
 };
 const downloadOverlay=()=>{
  const url=new URL(`/overlay/twitch/${encodeURIComponent(login)}`,origin).href;
  const html=`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Overlay de Plot</title><meta http-equiv="refresh" content="0; url=${url.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></head><body></body></html>`;
  const objectUrl=URL.createObjectURL(new Blob([html],{type:'text/html'}));
  const link=document.createElement('a');link.download=`plot-overlay-${login}.html`;link.href=objectUrl;link.click();
  setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
 };
 return <div className="streamer-tools">
  <Button variant="ghost" onClick={()=>void copy(`${origin}/join/twitch/${login}`,'el enlace del canal')}><Share2 size={15}/>Copiar enlace para compartir</Button>
  <Button variant="ghost" onClick={()=>void downloadQr()}><Download size={15}/>Descargar QR</Button>
  <section aria-label="Overlay para OBS">
   <h3>Overlay para OBS</h3>
   <p>En OBS agregá una fuente de navegador, activá «Archivo local» y elegí el archivo descargado. También podés pegar la URL en una fuente de navegador.</p>
   <Button variant="ghost" onClick={downloadOverlay}><Download size={15}/>Descargar overlay para OBS</Button>
   <Button variant="ghost" onClick={()=>void copy(`${origin}/overlay/twitch/${login}`,'la URL para OBS')}><Link2 size={15}/>Copiar URL para OBS</Button>
  </section>
  <a href={`/s/twitch/${login}`}><MonitorSmartphone size={15}/>Ver mis predicciones</a>
 </div>;
}

type Provider={isPhantom?:boolean;connect(options?:{onlyIfTrusted?:boolean}):Promise<{publicKey:{toString():string}}>;signMessage(message:Uint8Array,display:string):Promise<{signature:Uint8Array;publicKey?:{toString():string}}>};
type Account={wallet:string|null;twitch?:{login:string;displayName:string}|null};
type BotStatus={configured:boolean;available:boolean;enabled:boolean;phase:string;error:string|null};
const provider=()=>{const w=window as unknown as {phantom?:{solana?:Provider};solana?:Provider};return w.phantom?.solana??w.solana;};
async function request<T>(path:string,body?:unknown,extra:Record<string,string>={}):Promise<T>{
 const token=localStorage.getItem('pointsToken');const response=await fetch(path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:`Bearer ${token}`}:{}),...extra},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const result=await response.json();if(!response.ok)throw new Error(result.error||'No se pudo completar la conexión.');return result;
}
/**
 * Streamer channel configuration, hosted by the profile tab. /onboarding used to be this
 * surface; the app is the only entry now, so the block renders inline for streamer accounts.
 */
export function StreamerChannelConfig({account,onChanged}:{account:Account;onChanged:()=>Promise<void>|void}){
 const mode=useBettingMode();
 const [configured,setConfigured]=useState<boolean>(),[installed,setInstalled]=useState(!!provider()?.isPhantom),[busy,setBusy]=useState(''),[error,setError]=useState(''),[watching,setWatching]=useState(false);
 const [bot,setBot]=useState<BotStatus>(),[botError,setBotError]=useState('');
 const load=async()=>{if(!localStorage.getItem('pointsToken'))return;await request<Account>('/api/points/me');};
 const watch=async(channel:string)=>{
  const status=await request<{operatorMode:string}>('/api/byte/status');let headers:Record<string,string>={};
  if(status.operatorMode==='local'){const pair=await request<{token:string}>('/api/pair');headers={'x-operator-token':pair.token};}
  await request('/api/byte/twitch/watch',{channel},headers);setWatching(true);
 };
 useEffect(()=>{
  let active=true;const timer=setInterval(()=>setInstalled(!!provider()?.isPhantom),500);
  void (async()=>{try{
   const config=await request<{configured:boolean}>('/api/twitch/config');if(active)setConfigured(config.configured);
   const params=new URLSearchParams(location.search);
   const ticket=params.get('twitch_ticket'),oauthError=params.get('twitch_error'),botTicket=params.get('bot_ticket'),botError=params.get('bot_error');
   if(!ticket&&!oauthError&&!botTicket&&!botError)return;
   // Callbacks land here because the app is the only entry; clean the one-use ticket from the URL.
   for(const key of ['twitch_ticket','twitch_error','bot_ticket','bot_error','streamer'])params.delete(key);
   const query=params.toString();history.replaceState(null,'',`${location.pathname}${query?'?'+query:''}#profile`);
   if(oauthError){await load();throw new Error(oauthError==='canceled'?'Cancelaste la conexión con Twitch. Podés volver a intentar.':'No se pudo conectar Twitch. Volvé a intentar.');}
   if(ticket){setBusy('Finalizando Twitch…');await request('/api/twitch/complete',{ticket});}
   if(botTicket){setBusy('Agregando plotfun…');await request('/api/twitch/bot/complete',{ticket:botTicket});}
   await load();
   if(botError)throw new Error('No se pudo agregar el bot. Autorizá el mismo canal de Twitch que vinculaste a tu cuenta.');
   await onChanged();
  }catch(problem){if(active)setError((problem as Error).message);}finally{if(active)setBusy('');}})();
  return()=>{active=false;clearInterval(timer);};
 },[]);
 // The follow lives on the server: read it back so a reload keeps reporting the real state.
 useEffect(()=>{if(!account.twitch)return;let active=true;void request<{channels:string[]}>('/api/byte/twitch/channels').then(result=>{if(active)setWatching(result.channels.includes(account.twitch!.login));}).catch(()=>{if(active)setWatching(false);});return()=>{active=false;};},[account.twitch?.login]);
 useEffect(()=>{if(!account.twitch)return;let active=true;const update=()=>void request<BotStatus>('/api/twitch/bot/status').then(result=>{if(active){setBot(result);setBotError('');}}).catch((problem:Error)=>{if(active)setBotError(problem.message);});update();const timer=setInterval(update,5000);return()=>{active=false;clearInterval(timer);};},[account.twitch?.login]);
 const connectWallet=async()=>{setError('');setBusy('Conectando wallet…');try{
  const wallet=provider();if(!wallet?.isPhantom)throw new Error('Instalá Phantom y volvé a esta página.');
  const {publicKey}=await wallet.connect(),address=publicKey.toString();const challenge=await request<{challengeId:string;message:string}>('/api/auth/challenge',{address});
  setBusy('Confirmá la firma en Phantom…');const proof=await wallet.signMessage(new TextEncoder().encode(challenge.message),'utf8');if(proof.publicKey&&proof.publicKey.toString()!==address)throw new Error('La wallet cambió durante la firma. Volvé a conectar.');
  const result=await request<{token:string}>('/api/auth/verify',{challengeId:challenge.challengeId,signature:btoa(String.fromCharCode(...proof.signature))});localStorage.setItem('pointsToken',result.token);setWatching(false);await load();await onChanged();
 }catch(problem){const failure=problem as Error&{code?:number};setError(failure.code===4001?'Cancelaste la conexión o la firma. Podés volver a intentar.':failure.message);}finally{setBusy('');}};
 const connectTwitch=async()=>{setError('');setBusy('Abriendo Twitch…');try{const result=await request<{url:string}>('/api/twitch/start',{streamerOnboarding:true});location.assign(result.url);}catch(problem){setError((problem as Error).message);setBusy('');}};
 const register=async()=>{if(!account.twitch)return;setError('');setBusy('Activando tu canal…');try{await watch(account.twitch.login);await onChanged();}catch(problem){setError((problem as Error).message);}finally{setBusy('');}};
 const toggleBot=async()=>{setError('');setBusy(bot?.enabled?'Quitando plotfun…':'Abriendo Twitch…');try{if(bot?.enabled){await request('/api/twitch/bot/disable',{});setBot(await request<BotStatus>('/api/twitch/bot/status'));}else{const result=await request<{url:string}>('/api/twitch/bot/start',{});location.assign(result.url);}}catch(problem){setError((problem as Error).message);}finally{setBusy('');}};
 return <section className="phone-streamer-config" aria-label="Tu canal de streamer">
  <div className="phone-streamer-head"><h2>Tu canal de streamer</h2><BettingModeLabel mode={mode} short/></div>
  <p>Conectá tu wallet y verificá tu canal para seguir tus predicciones de Twitch.</p>
  <ol className="streamer-steps"><li><div><strong>Wallet Phantom</strong><p>{account.wallet?`${account.wallet.slice(0,6)}…${account.wallet.slice(-5)}`:'Conectá y firmá para crear tu cuenta.'}</p></div>{account.wallet?<Check aria-label="Conectada" size={20}/>:installed?<Button variant="outline" disabled={!!busy} onClick={()=>void connectWallet()}>Conectar Phantom</Button>:<PhantomHandoff className="plot-button button-outline button-md"/>}</li>
  <li><div><strong>Canal de Twitch</strong><p>{account.twitch?`@${account.twitch.login}`:configured===false?'La conexión con Twitch todavía no está configurada.':'Verificá que el canal es tuyo.'}</p></div>{account.twitch?<Check aria-label="Conectado" size={20}/>:<Button variant="outline" disabled={!account.wallet||configured!==true||!!busy} onClick={()=>void connectTwitch()}>Conectar Twitch</Button>}</li>
  <li><div><strong>Bot plotfun</strong><p aria-live="polite">{!account.twitch?'Vinculá tu canal para agregar el bot.':botError?`No se pudo consultar el bot: ${botError}`:bot?.configured===false?'El bot todavía no está configurado.':!bot?'Consultando el estado del bot…':bot.enabled?bot.phase==='connected'?'Conectado al chat. Probá !plot.':bot.error??(bot.available?'Conectando con el chat…':'El servicio está esperando la autorización de plotfun.'):'Anuncia predicciones y responde a !plot en tu chat.'}</p></div><Button variant="outline" disabled={!account.twitch||bot?.configured!==true||!!busy} onClick={()=>void toggleBot()}>{bot?.enabled?'Quitar bot':'Agregar bot'}</Button></li></ol>
  {busy&&<p role="status"><Loader2 size={16} className="animate-spin"/> {busy}</p>}{error&&<p className="auth-error" role="alert">{error}</p>}
  {account.twitch&&<div className="streamer-finish">{watching?<p role="status">Tu canal está en seguimiento. {mode==='byte'?'Las predicciones elegibles se replicarán en devnet.':'Sus predicciones aparecerán en tu panel.'}</p>:<Button className="auth-primary" disabled={!!busy} onClick={()=>void register()}>Activar seguimiento <ArrowRight size={16}/></Button>}
   <StreamerTools login={account.twitch.login}/></div>}
  <BettingModeNotice mode={mode}/>
 </section>;
}
