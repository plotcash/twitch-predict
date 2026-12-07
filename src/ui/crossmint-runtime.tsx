import {useEffect,useMemo} from 'react';
import {CrossmintAuthProvider,CrossmintEmbeddedCheckout,CrossmintProvider,CrossmintWalletProvider,SolanaWallet,useCrossmintAuth,useWallet} from '@crossmint/client-sdk-react-ui';
import {crossmintWallet} from '../plot/crossmint-wallet.js';
import type {ManagedWalletState} from './managed-wallet-context.js';

/**
 * Everything that touches the Crossmint SDK. It is loaded on demand (code-split) only when the
 * server enables Crossmint, so the first paint on phones never downloads the SDK.
 */

/** Blockhash comes from our server's RPC, so the browser needs no Solana RPC of its own. */
async function blockhash(){
  const response=await fetch('/api/managed-wallet/blockhash',{headers:{accept:'application/json'}});
  const body=await response.json().catch(()=>null) as {blockhash?:unknown}|null;
  if(!response.ok||typeof body?.blockhash!=='string')throw new Error('Could not prepare the transaction. Try again.');
  return body.blockhash;
}

/** Publishes the SDK session upward; the host owns the state that consumers read. */
function Bridge({clientApiKey,onState}:{clientApiKey:string;onState(state:ManagedWalletState):void}){
  const auth=useCrossmintAuth(),{wallet,status:walletStatus,error}=useWallet();
  const solana=useMemo(()=>{if(!wallet)return null;try{return SolanaWallet.from(wallet);}catch{return null;}},[wallet]);
  const client=useMemo(()=>solana?crossmintWallet({
    address:solana.address,
    sendTransaction:params=>solana.sendTransaction(params),
    approve:({transactionId})=>solana.approve({transactionId}),
    transaction:id=>solana.transaction(id) as Promise<{status?:string;onChain?:{txId?:string;txHash?:string}}>,
  },{blockhash}):null,[solana]);
  const status:ManagedWalletState['status']=auth.status==='initializing'?'loading':auth.status==='in-progress'?'logging-in':auth.status!=='logged-in'?'logged-out':walletStatus==='error'?'error':client?'ready':'creating-wallet';
  const value=useMemo<ManagedWalletState>(()=>({
    enabled:true,status,address:solana?.address,email:auth.user?.email,jwt:auth.jwt,client,
    error:walletStatus==='error'?(error?.message??'Could not load your wallet.'):undefined,
    login:()=>auth.login(),logout:()=>auth.logout(),
    // Rendered inside the app, outside this tree (the runtime is a sibling), so it brings its own provider.
    checkout:order=><CrossmintProvider apiKey={clientApiKey}><CrossmintEmbeddedCheckout orderId={order.orderId} clientSecret={order.clientSecret} payment={{crypto:{enabled:false},fiat:{enabled:true,allowedMethods:{card:true,applePay:true,googlePay:true}}}}/></CrossmintProvider>,
  }),[status,solana,auth,client,walletStatus,error,clientApiKey]);
  useEffect(()=>onState(value),[value,onState]);
  return null;
}

/** A module constant keeps the array identity stable across renders. */
const loginMethods:('google'|'email')[]=['google','email'];

/** A leaf next to the app, not a wrapper: mounting it late never remounts the app. */
export default function CrossmintRuntime({clientApiKey,prefetchOAuthUrls,onState}:{clientApiKey:string;/** True only when a tap mounted it: restoring a session needs no OAuth URLs. */prefetchOAuthUrls:boolean;onState(state:ManagedWalletState):void}){
  return <CrossmintProvider apiKey={clientApiKey} consoleLogLevel="warn">
    <CrossmintAuthProvider loginMethods={loginMethods} prefetchOAuthUrls={prefetchOAuthUrls} authModalTitle="Plot">
      <CrossmintWalletProvider createOnLogin={{chain:'solana',recoveryMethods:[{type:'email'}]}}>
        <Bridge clientApiKey={clientApiKey} onState={onState}/>
      </CrossmintWalletProvider>
    </CrossmintAuthProvider>
  </CrossmintProvider>;
}
