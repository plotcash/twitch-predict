import {useEffect,useState} from 'react';
import {getWallets} from '@wallet-standard/app';
import {apiRequest} from './session.js';

type Provider={isPhantom?:boolean;connect():Promise<{publicKey:{toString():string}}>;signMessage(message:Uint8Array,display:string):Promise<{signature:Uint8Array;publicKey?:{toString():string}}>};
export const phantomWallet=()=>(window as unknown as {phantom?:{solana?:Provider}}).phantom?.solana;

/** Whether Phantom is installed, kept current by wallet registration and page load events instead of a timer. */
export function usePhantomInstalled(){
 const [installed,setInstalled]=useState(()=>!!phantomWallet()?.isPhantom);
 useEffect(()=>{
  const sync=()=>setInstalled(!!phantomWallet()?.isPhantom),wallets=getWallets(),off=[wallets.on('register',sync),wallets.on('unregister',sync)];
  window.addEventListener('load',sync);sync();
  return()=>{off.forEach(stop=>stop());window.removeEventListener('load',sync);};
 },[]);
 return installed;
}

/** Proves the installed Phantom's address to the server and saves the session it returns. */
export async function signInWithPhantom(onSigning?:()=>void){
 const wallet=phantomWallet();if(!wallet?.isPhantom)throw new Error('Install Phantom in this browser and come back to this page.');
 const {publicKey}=await wallet.connect();const address=publicKey.toString();
 const challenge=await apiRequest<{challengeId:string;message:string}>('/api/auth/challenge',{address});
 onSigning?.();
 const signed=await wallet.signMessage(new TextEncoder().encode(challenge.message),'utf8');
 if(signed.publicKey&&signed.publicKey.toString()!==address)throw new Error('You switched wallets while signing in. Connect again.');
 const signature=btoa(String.fromCharCode(...new Uint8Array(signed.signature)));
 const result=await apiRequest<{token:string}>('/api/auth/verify',{challengeId:challenge.challengeId,signature});
 localStorage.setItem('pointsToken',result.token);
}
