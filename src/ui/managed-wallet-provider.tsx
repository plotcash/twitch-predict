import {Component,useCallback,useContext,useEffect,useMemo,useReducer,useRef,useState,type ErrorInfo,type ReactNode} from 'react';
import {hasCrossmintSession,managedConfig} from './lib/startup-prefetch.js';
import {disabledManagedWallet as disabled,ManagedWalletContext,type ManagedWalletState} from './managed-wallet-context.js';

/**
 * One managed-wallet session for the whole app (Crossmint smart wallet on Solana devnet).
 * Screens read it through `useManagedWallet`; only crossmint-runtime.tsx imports the Crossmint SDK.
 * The host owns the state. The SDK runtime is a sibling of the app, mounted only to restore a session
 * or after a tap on the login button, so the first screen never waits for it and the app never remounts.
 */
export type {ManagedWalletState,OnrampOrder} from './managed-wallet-context.js';
export function useManagedWallet(){return useContext(ManagedWalletContext);}
/** Tests and showcases inject a fixed session without the SDK. */
export function ManagedWalletTestProvider({value,children}:{value:ManagedWalletState;children:ReactNode}){return <ManagedWalletContext.Provider value={value}>{children}</ManagedWalletContext.Provider>;}

type Config={clientApiKey:string};
export type Runtime=typeof import('./crossmint-runtime.js')['default'];
type Reason='restore'|'login';
export type Phase=
  | {kind:'config'} | {kind:'off'} | {kind:'idle';config:Config}
  | {kind:'loading';config:Config;reason:Reason}
  | {kind:'mounted';config:Config;Runtime:Runtime;reason:Reason}
  | {kind:'failed';config:Config;error:string};
export type PhaseEvent=
  | {type:'config';config:Config|null;restore:boolean}
  | {type:'request-login'}
  | {type:'loaded';Runtime:Runtime}
  | {type:'fail';error:string};

export const RUNTIME_LOAD_ERROR='Google and email sign-in did not load. Try again.';

export function nextPhase(phase:Phase,event:PhaseEvent):Phase{
  switch(event.type){
    case 'config':
      if(phase.kind!=='config')return phase;
      return !event.config?{kind:'off'}:event.restore?{kind:'loading',config:event.config,reason:'restore'}:{kind:'idle',config:event.config};
    case 'request-login':
      return phase.kind==='idle'||phase.kind==='failed'?{kind:'loading',config:phase.config,reason:'login'}:phase;
    case 'loaded':
      return phase.kind==='loading'?{kind:'mounted',config:phase.config,Runtime:event.Runtime,reason:phase.reason}:phase;
    case 'fail':
      return phase.kind==='loading'||phase.kind==='mounted'?{kind:'failed',config:phase.config,error:event.error}:phase;
  }
}

/** What consumers see through `useManagedWallet()` for each phase. */
export function exposedState(phase:Phase,runtime:ManagedWalletState|null,requestLogin:()=>void):ManagedWalletState{
  const logout=async()=>{};
  switch(phase.kind){
    case 'config':return {...disabled,status:'loading'};
    case 'off':return disabled;
    case 'idle':return {enabled:true,status:'logged-out',client:null,login:requestLogin,logout};
    case 'loading':return {enabled:true,status:'loading',client:null,login:requestLogin,logout};
    // While the SDK restores a session its own login is not usable yet: a tap waits through the host and continues once it settles.
    case 'mounted':return !runtime?{enabled:true,status:'loading',client:null,login:requestLogin,logout}:runtime.status==='loading'?{...runtime,login:requestLogin}:runtime;
    case 'failed':return {enabled:true,status:'error',client:null,error:phase.error,login:requestLogin,logout};
  }
}

/** A tap waits for the SDK to settle. Any settled state ends the wait, but only `logged-out` means the tap still has to open the login. */
export function settlePendingLogin(pending:boolean,status:ManagedWalletState['status']|undefined):{pending:boolean;login:boolean}{
  if(!pending||!status||status==='loading')return {pending,login:false};
  return {pending:false,login:status==='logged-out'};
}

const loadRuntime=()=>import('./crossmint-runtime.js').then(module=>module.default);
/** Races the chunk against a cap so the app never waits forever on it. */
export function importRuntime(load:()=>Promise<Runtime>=loadRuntime,ms=8000):Promise<Runtime>{
  return new Promise<Runtime>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('The Crossmint runtime timed out.')),ms);
    load().then(resolve,reject).finally(()=>clearTimeout(timer));
  });
}

export function canPreload(connection:{saveData?:boolean}|undefined=typeof navigator==='undefined'?undefined:(navigator as {connection?:{saveData?:boolean}}).connection):boolean{return !connection?.saveData;}

let preloaded=false;
/** Downloads the chunk without mounting it (no Crossmint request leaves until it mounts), when the browser is idle. */
export function preloadRuntime():void{
  if(preloaded||typeof window==='undefined'||!canPreload())return;
  preloaded=true;
  const start=()=>{void loadRuntime().catch(()=>{preloaded=false;});};
  if('requestIdleCallback' in window)window.requestIdleCallback(start);else setTimeout(start,2000);
}

/** A crash inside the SDK must not take the app down with it. */
class RuntimeBoundary extends Component<{onError():void;children:ReactNode}>{
  override componentDidCatch(_error:Error,_info:ErrorInfo){this.props.onError();}
  override render(){return this.props.children;}
}

export function ManagedWalletProvider({children}:{children:ReactNode}){
  const [phase,dispatch]=useReducer(nextPhase,{kind:'config'} as Phase);
  const [runtime,setRuntime]=useState<ManagedWalletState|null>(null);
  const pendingLogin=useRef(false);
  const requestLogin=useCallback(()=>{pendingLogin.current=true;dispatch({type:'request-login'});},[]);
  const fail=useCallback(()=>{pendingLogin.current=false;setRuntime(null);dispatch({type:'fail',error:RUNTIME_LOAD_ERROR});},[]);

  useEffect(()=>{
    let live=true;
    void managedConfig().then(config=>{if(live)dispatch({type:'config',config,restore:hasCrossmintSession()});});
    return()=>{live=false;};
  },[]);
  useEffect(()=>{
    if(phase.kind!=='loading')return;
    let live=true;
    importRuntime().then(Runtime=>{if(live)dispatch({type:'loaded',Runtime});},()=>{if(live)fail();});
    return()=>{live=false;};
  },[phase.kind,fail]);
  // The tap that mounted the SDK continues on its own once the SDK reports there is no session.
  useEffect(()=>{
    const settled=settlePendingLogin(pendingLogin.current,runtime?.status);
    pendingLogin.current=settled.pending;
    if(settled.login)runtime?.login();
  },[runtime]);

  const value=useMemo(()=>exposedState(phase,runtime,requestLogin),[phase,runtime,requestLogin]);
  return <ManagedWalletContext.Provider value={value}>
    {children}
    {phase.kind==='mounted'&&<RuntimeBoundary onError={fail}><phase.Runtime clientApiKey={phase.config.clientApiKey} prefetchOAuthUrls={phase.reason==='login'} onState={setRuntime}/></RuntimeBoundary>}
  </ManagedWalletContext.Provider>;
}
