import {lazy,Suspense,useContext,useEffect,useState,type ReactNode} from 'react';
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

const CrossmintRuntime=lazy(()=>import('./crossmint-runtime.js'));
type Config={clientApiKey:string};
let configRequest:Promise<Config|null>|null=null;
function loadConfig(){
  configRequest??=fetch('/api/managed-wallet/config',{headers:{accept:'application/json'}})
    .then(async response=>response.ok?await response.json() as {clientApiKey?:unknown}:null)
    .then(body=>typeof body?.clientApiKey==='string'&&body.clientApiKey.startsWith('ck_')?{clientApiKey:body.clientApiKey}:null)
    .catch(()=>null);
  return configRequest;
}

export function ManagedWalletProvider({children}:{children:ReactNode}){
  const [config,setConfig]=useState<Config|null|undefined>(undefined);
  useEffect(()=>{let live=true;void loadConfig().then(value=>{if(live)setConfig(value);});return()=>{live=false;};},[]);
  const loading=<ManagedWalletContext.Provider value={{...disabled,status:'loading'}}>{children}</ManagedWalletContext.Provider>;
  if(!config)return config===undefined?loading:<ManagedWalletContext.Provider value={disabled}>{children}</ManagedWalletContext.Provider>;
  return <Suspense fallback={loading}><CrossmintRuntime clientApiKey={config.clientApiKey}>{children}</CrossmintRuntime></Suspense>;
}
