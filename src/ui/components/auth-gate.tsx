import {mobileBrowser} from '../lib/phantom-browser.js';
import {startPhantomMobile} from '../lib/phantom-mobile.js';
import {PhantomHandoff} from './phantom-handoff.js';
import {useEffect,useRef,useState} from 'react';
import {PollarProvider} from '@pollar/react';
import {PollarLoginButton} from '../pollar-login-button.js';
import {PlotMascot} from './plot.js';
import {Check} from 'lucide-react';

type Provider={isPhantom?:boolean;connect():Promise<{publicKey:{toString():string}}>;signMessage(message:Uint8Array,display:string):Promise<{signature:Uint8Array;publicKey?:{toString():string}}>};
type Login={token:string;account:{wallet?:string;id:string};handoff?:{flowId:string;extensionId:string;code:string}};
const phantomWallet=()=>(window as unknown as {phantom?:{solana?:Provider}}).phantom?.solana;
const extensionFlow=()=>{const raw=new URLSearchParams(location.hash.slice(1)).get('flow')??'';return /^[a-f0-9]{64}$/.test(raw)?raw:undefined;};
async function request<T>(path:string,body?:unknown):Promise<T>{
 const token=localStorage.getItem('pointsToken');
 const response=await fetch(path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 const data=await response.json();if(!response.ok)throw Object.assign(new Error(data.error||'No se pudo completar el acceso'),{status:response.status});return data;
}
/** Pair the extension tab that started the flow with the account that just signed in on the app. */
export async function completeExtensionFlow(flowId:string){
 const runtime=(globalThis as unknown as {chrome?:{runtime?:{sendMessage(id:string,message:unknown):Promise<{ok?:boolean;error?:string}>}}}).chrome?.runtime;
 if(!runtime?.sendMessage)throw new Error('Abrí este acceso en el mismo Chrome donde instalaste la extensión.');
 const handoff=await request<NonNullable<Login['handoff']>>('/api/auth/extension/authorize',{flowId});
 const response=await runtime.sendMessage(handoff.extensionId,{type:'AUTH_COMPLETE',flowId:handoff.flowId,code:handoff.code});
 if(!response?.ok)throw new Error(response?.error||'No se pudo vincular la extensión. Reintentá la conexión.');
 localStorage.setItem('linkedExtensionId',handoff.extensionId);
 sessionStorage.removeItem('plotExtensionFlow');
 return handoff;
}
/**
 * Start a provider connection for an account that is already signed in. The profile rows and
 * deep links use this instead of a separate screen: a connected user must still be able to
 * link Twitch, Google or Phantom without signing out first.
 */
export async function connectProvider(provider:'twitch'|'google'|'phantom',options:{streamerOnboarding?:boolean}={}):Promise<string|void>{
 if(provider==='twitch'||provider==='google'){
  const result=await request<{url:string}>(`/api/${provider}/start`,options.streamerOnboarding?{streamerOnboarding:true}:{});
  return result.url;
 }
 const wallet=phantomWallet();if(!wallet?.isPhantom)throw new Error('Instalá Phantom en este navegador y volvé a esta página.');
 const {publicKey}=await wallet.connect();const address=publicKey.toString();
 const challenge=await request<{challengeId:string;message:string}>('/api/auth/challenge',{address});
 const signed=await wallet.signMessage(new TextEncoder().encode(challenge.message),'utf8');
 if(signed.publicKey&&signed.publicKey.toString()!==address)throw new Error('Cambiaste de wallet durante el acceso. Volvé a conectar.');
 const signature=btoa(String.fromCharCode(...new Uint8Array(signed.signature)));
 const result=await request<Login>('/api/auth/verify',{challengeId:challenge.challengeId,signature});
 const previous=localStorage.getItem('pointsToken');if(previous&&previous!==result.token)localStorage.setItem('previousPointsToken',previous);
 localStorage.setItem('pointsToken',result.token);
}
/** The one sign-in surface. It used to live on /onboarding; the app renders it inline. */
export function AuthGate({onSignedIn}:{onSignedIn:()=>Promise<void>|void}){
 const [pollarKey,setPollarKey]=useState('');
 useEffect(()=>{let live=true;void fetch('/api/pollar/config').then(async r=>r.ok?r.json():null).then((x:{publishableKey?:string}|null)=>{if(live&&x?.publishableKey?.startsWith('pub_'))setPollarKey(x.publishableKey);}).catch(()=>{});return()=>{live=false;};},[]);
 const flowId=useRef(extensionFlow()).current;
 const [phase,setPhase]=useState('ready'),[error,setError]=useState(''),[installed,setInstalled]=useState(!!phantomWallet()?.isPhantom),[login,setLogin]=useState<Login>(),[flowReady,setFlowReady]=useState(!flowId),[missingPhantom,setMissingPhantom]=useState(false);
 const social=async(social:'twitch'|'google')=>{
  setError('');setPhase('connecting');
  try{
   if(localStorage.getItem('pointsToken')){
    try{await request('/api/points/me');}catch(problem){if((problem as {status?:number}).status===401)localStorage.removeItem('pointsToken');else throw problem;}
   }
   if(flowId)sessionStorage.setItem('plotExtensionFlow',flowId);
   const result=await request<{url:string}>(`/api/${social}/start`,{});
   location.assign(result.url);
  }catch(problem){setError((problem as Error).message);setPhase('ready');}
 };
 const finish=async(result:Login)=>{
  if(result.handoff){
   setPhase('linking');
   const runtime=(globalThis as unknown as {chrome?:{runtime?:{sendMessage(id:string,message:unknown):Promise<{ok?:boolean;error?:string}>}}}).chrome?.runtime;
   if(!runtime?.sendMessage)throw new Error('Abrí este acceso en el mismo Chrome donde instalaste la extensión.');
   const response=await runtime.sendMessage(result.handoff.extensionId,{type:'AUTH_COMPLETE',flowId:result.handoff.flowId,code:result.handoff.code});
   if(!response?.ok)throw new Error(response?.error||'No se pudo vincular la extensión. Reintentá la conexión.');
   localStorage.setItem('linkedExtensionId',result.handoff.extensionId);
  }
  sessionStorage.removeItem('plotExtensionFlow');
  // A flow id lives in the URL hash for the extension popup; drop it once the account is linked.
  if(flowId){const url=new URL(location.href);url.hash='';history.replaceState(null,'',url);}
  setPhase('done');
  await onSignedIn();
 };
 const connect=async()=>{
  setError('');
  try{
   if(login){await finish(login);return;}
   const wallet=phantomWallet();if(!wallet?.isPhantom){setInstalled(false);setMissingPhantom(true);throw new Error('Instalá Phantom en este navegador y volvé a esta página.');}
   setPhase('connecting');const {publicKey}=await wallet.connect();const address=publicKey.toString();
   const challenge=await request<{challengeId:string;message:string}>('/api/auth/challenge',{address,...(flowId?{flowId}:{})});
   setPhase('signing');const signed=await wallet.signMessage(new TextEncoder().encode(challenge.message),'utf8');
   if(signed.publicKey&&signed.publicKey.toString()!==address)throw new Error('Cambiaste de wallet durante el acceso. Volvé a conectar.');
   const signature=btoa(String.fromCharCode(...new Uint8Array(signed.signature)));
   const result=await request<Login>('/api/auth/verify',{challengeId:challenge.challengeId,signature});
   const previous=localStorage.getItem('pointsToken');if(previous&&previous!==result.token)localStorage.setItem('previousPointsToken',previous);
   localStorage.setItem('pointsToken',result.token);localStorage.setItem('plotLoginMethod','phantom');setLogin(result);await finish(result);
  }catch(problem){const failure=problem as Error&{code?:number};setError(failure.code===4001?'Cancelaste la conexión o la firma. Podés volver a intentar.':failure.message);setPhase('ready');}
 };
 // Deep links from the profile land straight on the provider, so a connect row is one click.
 const deepLinkStarted=useRef(false);
 useEffect(()=>{
  if(deepLinkStarted.current)return;
  const wanted=new URLSearchParams(location.search).get('connect');
  if(!wanted)return;
  deepLinkStarted.current=true;
  if(wanted==='twitch'||wanted==='google'){void social(wanted);return;}
  if(wanted==='phantom'&&(!mobileBrowser()||phantomWallet()?.isPhantom)){void connect();}
 },[]);
 useEffect(()=>{let active=true;const timer=setInterval(()=>setInstalled(!!phantomWallet()?.isPhantom),500);if(flowId)void request('/api/auth/flow/'+encodeURIComponent(flowId)).then(()=>{if(active)setFlowReady(true);}).catch(problem=>{if(active)setError((problem as Error).message);});return()=>{active=false;clearInterval(timer);};},[]);
 const autoStarted=useRef(false);
 // Only a tab the extension opened may connect the wallet on its own; a plain visit always clicks first.
 const autoConnect=new URLSearchParams(location.search).has('extension');
 useEffect(()=>{if(autoConnect&&flowReady&&installed&&!new URLSearchParams(location.search).get('connect')&&!autoStarted.current){autoStarted.current=true;void connect();}},[autoConnect,flowReady,installed]);
 const busy=phase!=='ready';
 return <section className="phone-sign-in" aria-label="Sign in">
  <div className="auth-progress"><span>{flowId?<><Check size={14}/> Extension installed</>:<>plot</>}</span><span>Account and dashboard</span></div>
  <PlotMascot/>
  <h2>Your account, also<br/>on stream.</h2>
  <p>Access your points and bets from chat, the extension and the dashboard.</p>
  <div className="auth-social" role="group" aria-label="Formas de entrar">
   {/* Mobile browsers have no injected wallet: hand off to the Phantom app and return via deep link. */}
   <button type="button" disabled={busy||!flowReady} onClick={()=>{if(!installed&&!phantomWallet()?.isPhantom&&mobileBrowser()&&!flowId){startPhantomMobile(null);return;}void connect();}}>{busy?'Connecting…':'Continue with Phantom'}</button>
   {!installed&&missingPhantom&&<PhantomHandoff className="auth-phantom" allowMobile={false} showIcon/>}
   {pollarKey?<PollarProvider client={{apiKey:pollarKey}}><PollarLoginButton busy={busy||!flowReady} onSession={async session=>{localStorage.setItem('pointsToken',session.token);localStorage.setItem('plotLoginMethod','pollar');if(flowId)await completeExtensionFlow(flowId);await finish({token:session.token,account:{id:'',wallet:session.wallet}});}}/></PollarProvider>:<p role="status">Acceso con Pollar no disponible.</p>}
  </div>
  {error&&<p className="auth-error" role="alert">{error}</p>}
 </section>;
}
