import {useEffect,useState,type FormEvent} from 'react';
import {createRoot} from 'react-dom/client';
import type {TradingAsset} from '../trading/types.js';
import type {TradingChannel} from '../cloud/trading-channels.js';
import {TradingConfig,type TradingApi} from './trading-config.js';

type ChannelSummary={login:string;displayName:string;asset:TradingAsset|null};

async function request<T>(path:string,body?:unknown,method=body===undefined?'GET':'POST'):Promise<T>{
 const response=await fetch('/api/trading/operator'+path,{method,credentials:'same-origin',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 if(response.status===204)return undefined as T;
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Object.assign(new Error(data.error??'The operator panel is not available.'),{status:response.status});
 return data as T;
}

function Operator(){
 const [channels,setChannels]=useState<ChannelSummary[]|null>(null),[channel,setChannel]=useState<TradingChannel>();
 const [password,setPassword]=useState(''),[newLogin,setNewLogin]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const loadChannels=async()=>setChannels((await request<{channels:ChannelSummary[]}>('/channels')).channels);
 const run=async(work:()=>Promise<void>)=>{
  setBusy(true);setError('');
  try{await work();}catch(problem){if((problem as {status?:number}).status===401){setChannels(null);setChannel(undefined);}setError(problem instanceof Error?problem.message:'Could not complete the operation.');}
  finally{setBusy(false);}
 };
 useEffect(()=>{void loadChannels().catch(()=>{});},[]);
 const open=(login:string)=>void run(async()=>{
  setChannel(undefined);
  if(!login)return;
  setChannel((await request<{channel:TradingChannel}>(`/channels/${encodeURIComponent(login)}`)).channel);
 });
 const submitLogin=(event:FormEvent)=>{
  event.preventDefault();
  const value=password;setPassword('');
  void run(async()=>{await request('/session',{password:value});await loadChannels();});
 };
 const addChannel=(event:FormEvent)=>{
  event.preventDefault();
  const login=newLogin.trim().replace(/^@/,'').toLowerCase();
  if(login){setNewLogin('');open(login);}
 };
 const login=channel?.login;
 const api:TradingApi={
  search:query=>request(`/search?q=${encodeURIComponent(query)}`),
  setAsset:ref=>request(`/channels/${encodeURIComponent(login!)}/asset`,{ref}),
  saveSettings:(settings,revision)=>request(`/channels/${encodeURIComponent(login!)}/settings`,{settings,revision}),
  reload:()=>request(`/channels/${encodeURIComponent(login!)}`),
 };
 const updated=(next:TradingChannel)=>{setChannel(next);void loadChannels().catch(()=>{});};
 return <main className="lol-page trading-page">
  <header className="lol-page-head"><h1>Trading channels</h1>{channels&&<button className="lol-button" disabled={busy} onClick={()=>void run(async()=>{await request('/session',undefined,'DELETE');setChannels(null);setChannel(undefined);})}>Sign out</button>}</header>
  {error&&<p role="alert" className="lol-error">{error}</p>}
  {!channels?<form className="lol-card" onSubmit={submitLogin}>
   <label htmlFor="trading-password">Operator password</label>
   <input id="trading-password" type="password" autoComplete="current-password" value={password} onChange={event=>setPassword(event.target.value)} required/>
   <button className="lol-button lol-primary" disabled={busy||!password}>Sign in</button>
  </form>:<div className="lol-list">
   <label className="lol-card">Twitch channel<select value={login??''} disabled={busy} onChange={event=>open(event.target.value)}>
    <option value="">Pick a channel</option>
    {channels.map(entry=><option key={entry.login} value={entry.login}>{entry.displayName} (@{entry.login}){entry.asset?` · ${entry.asset.symbol}`:''}</option>)}
   </select>{!channels.length&&<p className="lol-detail">No streamers yet. Add a channel by its Twitch username.</p>}</label>
   <form className="lol-card" aria-label="Add a channel" onSubmit={addChannel}>
    <label htmlFor="trading-new-channel">Other channel</label>
    <input id="trading-new-channel" autoCapitalize="off" autoComplete="off" spellCheck={false} placeholder="Twitch username" value={newLogin} onChange={event=>setNewLogin(event.target.value)}/>
    <button className="lol-button" disabled={busy||!newLogin.trim()}>Open channel</button>
   </form>
   {channel&&<section className="lol-card" aria-labelledby="trading-channel-title">
    <h2 id="trading-channel-title">{channel.displayName} <span className="lol-detail">@{channel.login}</span></h2>
    <TradingConfig channel={channel} api={api} onChannel={updated}/>
   </section>}
  </div>}
 </main>;
}
createRoot(document.getElementById('trading-root')!).render(<Operator/>);
