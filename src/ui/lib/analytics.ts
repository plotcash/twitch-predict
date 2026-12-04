import type {IntentEvent,IntentProperties} from '../../analytics/events.js';
import {sessionToken} from './session.js';

const ID_KEY='plotVisit';
let memoryId='';
const optedOut=()=>!!(navigator as {globalPrivacyControl?:boolean}).globalPrivacyControl;
/** One id per tab, gone when it closes. The server replaces it with the account once there is a session. */
export function anonymousId():string|undefined{
 if(optedOut())return undefined;
 const fresh=()=>`anon-${crypto.randomUUID()}`;
 try{
  let id=sessionStorage.getItem(ID_KEY);
  if(!id){id=memoryId||fresh();sessionStorage.setItem(ID_KEY,id);}
  return id;
 }catch{return memoryId||=fresh();}
}
/** The next person to sign in on this tab is somebody else. */
export function forgetVisit(){memoryId='';try{sessionStorage.removeItem(ID_KEY);}catch{/* nothing stored */}}

/** Fire and forget: it never throws, never delays an action and never shows an error. */
export function track<Name extends IntentEvent>(event:Name,properties:IntentProperties<Name>):void{
 try{
  if(optedOut())return;
  const token=sessionToken();
  // keepalive lets the request finish when the action leaves the page (OAuth, Phantom).
  void fetch('/api/events',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify({anonymousId:anonymousId(),event,properties})}).catch(()=>{});
 }catch{/* storage or fetch unavailable */}
}

type Failure=IntentProperties<'action_failed'>;
/** Reduces any error to a fixed list. The message itself stays here: it may name a wallet, an email or an amount. */
export function failureCode(problem:unknown):Failure['code']{
 const {code,status,name,message=''}=(problem??{}) as {code?:unknown;status?:number;name?:string;message?:string};
 if(code===4001||/cancel|reject(ed)? the request|declined|denied/i.test(message))return 'canceled';
 if(name==='TimeoutError'||name==='AbortError'||name==='TypeError')return 'network';
 if(/expired/i.test(message))return 'expired';
 // plotTransport reports the HTTP status only inside its message.
 const http=status??Number(/\((\d{3})\)/.exec(message)?.[1]);
 if(http>=500)return 'unavailable';
 if(http>=400)return 'rejected';
 return 'other';
}
export const trackFailure=(action:Failure['action'],stage:Failure['stage'],problem:unknown)=>track('action_failed',{action,stage,code:failureCode(problem)});
