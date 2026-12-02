import {useContext,useEffect,useState,type ReactNode} from 'react';
import {disabledManagedWallet as disabled,ManagedWalletContext,type ManagedWalletState} from './managed-wallet-context.js';

/**
 * One managed-wallet session for the whole app (Crossmint smart wallet on Solana devnet).
 * Screens read it through `useManagedWallet`; only crossmint-runtime.tsx imports the Crossmint SDK,
 * and it is fetched on demand once the server says Crossmint is enabled.
 */
export type {ManagedWalletState,OnrampOrder} from './managed-wallet-context.js';
export function useManagedWallet(){return useContext(ManagedWalletContext);}
/** Tests and showcases inject a fixed session without the SDK. */
export function ManagedWalletTestProvider({value,children}:{value:ManagedWalletState;children:ReactNode}){return <ManagedWalletContext.Provider value={value}>{children}</ManagedWalletContext.Provider>;}

type Config={clientApiKey:string};
type Runtime=typeof import('./crossmint-runtime.js')['default'];
type Ready={config:Config|null;Runtime:Runtime|null};
let runtimeRequest:Promise<Ready>|null=null;
/**
 * Config and the SDK chunk load once, before the app mounts. Swapping the wrapper around a mounted
 * app (loading provider -> Suspense -> Crossmint providers) remounted it twice, resetting state and
 * repeating every startup request.
 */
function loadRuntime(){
  runtimeRequest??=fetch('/api/managed-wallet/config',{headers:{accept:'application/json'}})
    .then(async response=>response.ok?await response.json() as {clientApiKey?:unknown}:null)
    .then(body=>typeof body?.clientApiKey==='string'&&body.clientApiKey.startsWith('ck_')?{clientApiKey:body.clientApiKey}:null)
    .catch(()=>null)
    .then(async config=>{
      if(!config)return {config:null,Runtime:null};
      // Without the SDK the app still works with Phantom; it never waits forever on a chunk.
      const Runtime=await Promise.race([import('./crossmint-runtime.js').then(m=>m.default),new Promise<null>(resolve=>setTimeout(()=>resolve(null),8000))]).catch(()=>null);
      return {config:Runtime?config:null,Runtime};
    });
  return runtimeRequest;
}
if(typeof window!=='undefined'&&!document.body?.dataset.mode)void loadRuntime();

export function ManagedWalletProvider({children}:{children:ReactNode}){
  const [ready,setReady]=useState<Ready|undefined>(undefined);
  useEffect(()=>{let live=true;void loadRuntime().then(value=>{if(live)setReady(value);});return()=>{live=false;};},[]);
  if(!ready)return <div className="phone-loading" role="status" aria-live="polite">Loading…</div>;
  const {config,Runtime}=ready;
  if(!config||!Runtime)return <ManagedWalletContext.Provider value={disabled}>{children}</ManagedWalletContext.Provider>;
  return <Runtime clientApiKey={config.clientApiKey}>{children}</Runtime>;
}
