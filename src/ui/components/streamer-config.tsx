import {useEffect,useState} from 'react';
import {Bot,Download,Link2,Share2} from 'lucide-react';
import {drawQr} from '../streamer-page.js';

type BotStatus={configured:boolean;available:boolean;enabled?:boolean;phase?:string;error?:string|null};
async function botRequest<T>(path:string,body?:unknown):Promise<T>{
 const token=localStorage.getItem('pointsToken');
 const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'Could not reach the chat bot.');return result as T;
}
const botLabel=(bot:BotStatus|undefined)=>!bot?'Checking…':bot.configured===false?'Not configured yet':!bot.enabled?'Announces predictions and answers !plot in your chat':bot.phase==='connected'?'Connected to your chat. Try !plot.':bot.error??(bot.available?'Connecting to your chat…':'Waiting for the plotfun authorization');

/** Adds or removes the plotfun bot from the linked channel; Twitch returns here with a one-use bot_ticket. */
function ChatBotRow(){
 const [bot,setBot]=useState<BotStatus>(),[busy,setBusy]=useState(''),[error,setError]=useState('');
 useEffect(()=>{
  let active=true;
  const update=()=>void botRequest<BotStatus>('/api/twitch/bot/status').then(result=>{if(active)setBot(result);}).catch(()=>{});
  void (async()=>{
   const params=new URLSearchParams(location.search),ticket=params.get('bot_ticket'),failed=params.get('bot_error');
   if(ticket||failed){
    params.delete('bot_ticket');params.delete('bot_error');const query=params.toString();history.replaceState(null,'',`${location.pathname}${query?'?'+query:''}#profile`);
    if(failed){if(active)setError('Could not add the bot. Authorize the same Twitch channel you linked to your account.');}
    else{if(active)setBusy('Adding plotfun…');try{await botRequest('/api/twitch/bot/complete',{ticket});}catch(problem){if(active)setError((problem as Error).message);}finally{if(active)setBusy('');}}
   }
   update();
  })();
  const timer=setInterval(update,5000);return()=>{active=false;clearInterval(timer);};
 },[]);
 const toggle=async()=>{setError('');setBusy(bot?.enabled?'Removing plotfun…':'Opening Twitch…');try{
  if(bot?.enabled){await botRequest('/api/twitch/bot/disable',{});setBot(await botRequest<BotStatus>('/api/twitch/bot/status'));setBusy('');}
  else{const result=await botRequest<{url:string}>('/api/twitch/bot/start',{});location.assign(result.url);}
 }catch(problem){setError((problem as Error).message);setBusy('');}};
 return <>
  <div className="phone-connected-row" data-connected={bot?.phase==='connected'?'true':undefined}><span className="phone-connected-icon"><Bot size={20}/></span><span className="phone-connected-label">Chat bot</span><small className="phone-connected-status" aria-live="polite">{busy||botLabel(bot)}</small><button type="button" className="phone-connected-action" disabled={!bot||bot.configured!==true||!!busy} onClick={()=>void toggle()}>{bot?.enabled?'Remove':'Add'}</button></div>
  {error&&<p className="auth-error" role="alert">{error}</p>}
 </>;
}

export function StreamerChannelConfig({login}:{login:string}){
 const origin=location.origin;
 const shareUrl=`${origin}/app?channel=${encodeURIComponent(login)}#markets`;
 const copy=async(value:string,label:string)=>{try{await navigator.clipboard.writeText(value);}catch{window.prompt(`Copy ${label}:`,value);}};
 const downloadQr=async()=>{
  const canvas=document.createElement('canvas');
  await drawQr(canvas,shareUrl);
  const link=document.createElement('a');link.download=`plot-qr-${login}.png`;link.href=canvas.toDataURL('image/png');link.click();
 };
 const downloadOverlay=()=>{
  const url=new URL(`/overlay/twitch/${encodeURIComponent(login)}`,origin).href;
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plot overlay</title><meta http-equiv="refresh" content="0; url=${url.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></head><body></body></html>`;
  const objectUrl=URL.createObjectURL(new Blob([html],{type:'text/html'}));
  const link=document.createElement('a');link.download=`plot-overlay-${login}.html`;link.href=objectUrl;link.click();
  setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
 };
 return <section className="phone-share" aria-label="Your channel">
  <h2>Your channel</h2>
  <ChatBotRow/>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Share2 size={20}/></span><span className="phone-connected-label">Share link</span><small className="phone-connected-status">{shareUrl}</small><button type="button" className="phone-connected-action" onClick={()=>void copy(shareUrl,'the channel link')}>Copy</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Download size={20}/></span><span className="phone-connected-label">QR code</span><small className="phone-connected-status">To share your predictions</small><button type="button" className="phone-connected-action" onClick={()=>void downloadQr()}>Download</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Link2 size={20}/></span><span className="phone-connected-label">OBS URL</span><small className="phone-connected-status">{`${origin}/overlay/twitch/${login}`}</small><button type="button" className="phone-connected-action" onClick={()=>void copy(`${origin}/overlay/twitch/${login}`,'the OBS URL')}>Copy</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Download size={20}/></span><span className="phone-connected-label">OBS overlay</span><small className="phone-connected-status">Download the file to add it as a browser source</small><button type="button" className="phone-connected-action" onClick={downloadOverlay}>Download</button></div>
 </section>;
}
