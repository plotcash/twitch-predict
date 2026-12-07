import {mobileBrowser} from '../lib/phantom-browser.js';
import {startPhantomMobile} from '../lib/phantom-mobile.js';
import {PhantomHandoff} from './phantom-handoff.js';
import {useEffect,useRef,useState} from 'react';
import {ManagedLoginButton} from '../managed-login-button.js';
import {PlotMascot} from './plot.js';
import {apiRequest as request} from '../lib/session.js';
import {track,trackFailure} from '../lib/analytics.js';
import {phantomWallet,signInWithPhantom} from '../lib/phantom-sign-in.js';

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
 await signInWithPhantom();
}
/** The one sign-in surface. It used to live on /onboarding; the app renders it inline. */
export function AuthGate({onSignedIn,notice}:{onSignedIn:()=>Promise<void>|void;notice?:string}){
 const [phase,setPhase]=useState('ready'),[error,setError]=useState(''),[installed,setInstalled]=useState(!!phantomWallet()?.isPhantom),[missingPhantom,setMissingPhantom]=useState(false);
 const social=async(social:'twitch'|'google')=>{
  setError('');setPhase('connecting');
  try{
   if(localStorage.getItem('pointsToken')){
    try{await request('/api/points/me');}catch(problem){if((problem as {status?:number}).status===401)localStorage.removeItem('pointsToken');else throw problem;}
   }
   const result=await request<{url:string}>(`/api/${social}/start`,{});
   location.assign(result.url);
  }catch(problem){trackFailure('login','start',problem);setError((problem as Error).message);setPhase('ready');}
 };
 const finish=async()=>{
  setPhase('done');
  await onSignedIn();
 };
 const connect=async()=>{
  setError('');
  let stage:'start'|'sign'='start';
  try{
   if(!phantomWallet()?.isPhantom){setInstalled(false);setMissingPhantom(true);}
   setPhase('connecting');await signInWithPhantom(()=>{stage='sign';setPhase('signing');});
   localStorage.setItem('plotLoginMethod','phantom');track('signed_in',{method:'phantom'});await finish();
  }catch(problem){const failure=problem as Error&{code?:number};trackFailure('login',stage,problem);setError(failure.code===4001?'You canceled the connection or signature. You can try again.':failure.message);setPhase('ready');}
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
 useEffect(()=>{const timer=setInterval(()=>setInstalled(!!phantomWallet()?.isPhantom),500);return()=>clearInterval(timer);},[]);
 const busy=phase!=='ready';
 return <section className="phone-sign-in" aria-label="Sign in">
  <div className="auth-progress"><span>Account and dashboard</span></div>
  <PlotMascot/>
  <h2>Your account, also<br/>on stream.</h2>
  <p>Access your points and bets from chat and the dashboard.</p>
  {notice&&<p className="auth-notice" role="status">{notice}</p>}
  <div className="auth-social" role="group" aria-label="Ways to sign in">
   {/* Mobile browsers have no injected wallet: hand off to the Phantom app and return via deep link. */}
   <button type="button" disabled={busy} onClick={()=>{if(!installed&&!phantomWallet()?.isPhantom&&mobileBrowser()){startPhantomMobile(null);return;}void connect();}}>{busy?'Connecting…':'Continue with Phantom'}</button>
   {!installed&&missingPhantom&&<PhantomHandoff className="auth-phantom" allowMobile={false} showIcon/>}
   <ManagedLoginButton busy={busy} onSession={async session=>{localStorage.setItem('pointsToken',session.token);localStorage.setItem('plotLoginMethod','crossmint');track('signed_in',{method:'crossmint'});await finish();}}/>
  </div>
  {error&&<p className="auth-error" role="alert">{error}</p>}
 </section>;
}
