import {useMemo,type ReactNode} from 'react';
import {CrossmintAuthProvider,CrossmintEmbeddedCheckout,CrossmintProvider,CrossmintWalletProvider,SolanaWallet,useCrossmintAuth,useWallet} from '@crossmint/client-sdk-react-ui';
import {crossmintWallet} from '../plot/crossmint-wallet.js';
import {ManagedWalletContext,type ManagedWalletState} from './managed-wallet-context.js';

/**
 * Everything that touches the Crossmint SDK. It is loaded on demand (code-split) only when the
 * server enables Crossmint, so the first paint on phones never downloads the SDK.
 */

/** Blockhash comes from our server's RPC, so the browser needs no Solana RPC of its own. */
async function blockhash(){
  const response=await fetch('/api/managed-wallet/blockhash',{headers:{accept:'application/json'}});
  const body=await response.json().catch(()=>null) as {blockhash?:unknown}|null;
  if(!response.ok||typeof body?.blockhash!=='string')throw new Error('No se pudo preparar la transacción. Reintentá.');
  return body.blockhash;
}

function Bridge({children}:{children:ReactNode}){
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
    error:walletStatus==='error'?(error?.message??'No se pudo cargar tu wallet.'):undefined,
    login:()=>auth.login(),logout:()=>auth.logout(),
    checkout:order=><CrossmintEmbeddedCheckout orderId={order.orderId} clientSecret={order.clientSecret} payment={{crypto:{enabled:false},fiat:{enabled:true,allowedMethods:{card:true,applePay:true,googlePay:true}}}}/>,
  }),[status,solana,auth,client,walletStatus,error]);
  return <ManagedWalletContext.Provider value={value}>{children}</ManagedWalletContext.Provider>;
}

export default function CrossmintRuntime({clientApiKey,children}:{clientApiKey:string;children:ReactNode}){
  return <CrossmintProvider apiKey={clientApiKey} consoleLogLevel="warn">
    <CrossmintAuthProvider loginMethods={['google','email']} authModalTitle="Plot">
      <CrossmintWalletProvider createOnLogin={{chain:'solana',recoveryMethods:[{type:'email'}]}}>
        <Bridge>{children}</Bridge>
      </CrossmintWalletProvider>
    </CrossmintAuthProvider>
  </CrossmintProvider>;
}
