import {useEffect,useState} from 'react';

/** Twitch profile pictures for market cards. Cards that render together share one request; a login is asked once per page. */
const known=new Map<string,string|null>();
const waiting=new Map<string,((url:string|null)=>void)[]>();
/** Logins already asked for: a card that mounts meanwhile waits for that answer instead of asking again. */
const asking=new Set<string>();
let queued=false;

function flush(){
 queued=false;
 const logins=[...waiting.keys()].filter(login=>!known.has(login)&&!asking.has(login)).slice(0,50);
 if(!logins.length)return;
 for(const login of logins)asking.add(login);
 // A failed request shows initials now and is asked again by the next card that mounts.
 const settle=(avatars:Record<string,string|null>,ok:boolean)=>{
  for(const login of logins){
   asking.delete(login);
   const own=Object.hasOwn(avatars,login)?avatars[login]:null,url=typeof own==='string'?own:null;if(ok)known.set(login,url);
   for(const done of waiting.get(login)??[])done(url);
   waiting.delete(login);
  }
  if(waiting.size)schedule();
 };
 void fetch(`/api/twitch/avatars?logins=${logins.join(',')}`).then(r=>r.ok?r.json():null).then(body=>body?.avatars?settle(body.avatars,true):settle({},false),()=>settle({},false));
}
function schedule(){if(!queued){queued=true;setTimeout(flush,0);}}

/** The streamer's picture, or null while it loads, when Twitch has none, or for an invalid login. */
export function useStreamerAvatar(login:string|null|undefined){
 const key=login&&/^[a-z0-9_]{1,40}$/i.test(login)?login.toLowerCase():null;
 const [url,setUrl]=useState(()=>key?known.get(key)??null:null);
 useEffect(()=>{
  if(!key){setUrl(null);return;}
  if(known.has(key)){setUrl(known.get(key)!);return;}
  let active=true;
  waiting.set(key,[...waiting.get(key)??[],value=>{if(active)setUrl(value);}]);
  schedule();
  return()=>{active=false;};
 },[key]);
 return url;
}
