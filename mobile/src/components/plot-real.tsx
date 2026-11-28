import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {BackHandler,View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {PublicKey} from '@solana/web3.js';
import {allowLocalGateway} from '../lib/config';
import {usePlot} from '../lib/state';
import {walletError,walletProvider,type WalletKind} from '../lib/wallet';
import {PlotClientController} from '../../../src/plot/client-controller';
import {
 validateClaimArgs,
 validatePackageId,
 validatePredictionArgs,
 validateWalletId,
 type PlotUiState,
} from '../../../src/plot/ui-bridge';
import PlotAppDom,{type PlotDomHandle} from './plot-app-dom';

function signingPolicy(){
 const program=process.env.EXPO_PUBLIC_PLOT_PROGRAM_ID;
 const mint=process.env.EXPO_PUBLIC_PLOT_MINT;
 const network=process.env.EXPO_PUBLIC_PLOT_NETWORK;
 if(!(network==='devnet'||(network==='localnet'&&allowLocalGateway))||!program||!mint){
  throw new Error('Configurá el programa y mint PLOT de prueba antes de iniciar sesión.');
 }
 return {program:new PublicKey(program),mint:new PublicKey(mint)};
}

const secureSessionStore={
 getItem:SecureStore.getItemAsync,
 setItem:SecureStore.setItemAsync,
 deleteItem:SecureStore.deleteItemAsync,
};

export function PlotReal(){
 const {base,kind,certified}=usePlot();
 const [selectedKind,setSelectedKind]=useState<WalletKind>(kind);
 const [loadingMarkets,setLoadingMarkets]=useState(true);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const [canDomGoBack,setCanDomGoBack]=useState(false);
 const domRef=useRef<PlotDomHandle|null>(null);

 useEffect(()=>{setSelectedKind(kind);},[kind]);

 const controller=useMemo(()=>new PlotClientController({
  base,
  sessionStore:secureSessionStore,
  stateStore:AsyncStorage,
  signingPolicy,
  randomId:()=>Crypto.randomUUID(),
 }),[base]);

 const [snapshot,setSnapshot]=useState(()=>controller.snapshot());

 useEffect(()=>{
  setSnapshot(controller.snapshot());
  setError('');
  setMessage('');
  if(!base){
   setLoadingMarkets(false);
   return;
  }
  let active=true;
  setLoadingMarkets(true);
  controller.loadPublic()
   .then(next=>{if(active)setSnapshot(next);})
   .catch(()=>{if(active)setError('No se pudieron consultar los mercados PLOT.');})
   .finally(()=>{if(active)setLoadingMarkets(false);});
  return()=>{active=false;};
 },[base,controller]);

 useEffect(()=>{
  const sub=BackHandler.addEventListener('hardwareBackPress',()=>{
   if(!canDomGoBack)return false;
   domRef.current?.handleBack();
   return true;
  });
  return()=>sub.remove();
 },[canDomGoBack]);

 const execute=useCallback(async(work:()=>Promise<ReturnType<PlotClientController['snapshot']>>,feedback='')=>{
  setBusy(true);
  setError('');
  setMessage('');
  try{
   const next=await work();
   setSnapshot(next);
   if(feedback)setMessage(feedback);
  }catch(e){
   setError(walletError(e));
   try{setSnapshot(await controller.refresh());}catch{/* Preserve original error and saved state. */}
  }finally{
   setBusy(false);
  }
 },[controller]);

 let signingConfigured=true;
 try{signingPolicy();}catch{signingConfigured=false;}

 const wallets=useMemo(()=>[
  {id:'mwa',name:'Mobile Wallet Adapter (Devnet)'},
  ...(certified?[{id:'seeker',name:'Seeker Wallet nativa'}]:[]),
 ],[certified]);

 const uiState:PlotUiState={
  configured:Boolean(base),
  signingConfigured,
  wallets,
  selectedWalletId:selectedKind,
  wallet:snapshot.wallet,
  account:snapshot.account,
  markets:snapshot.markets,
  packages:snapshot.packages,
  purchase:snapshot.purchase,
  intent:snapshot.intent,
  loadingMarkets,
  busy,
  error,
  message,
 };

 return <View style={{flex:1}}>
  <PlotAppDom
   ref={domRef}
   state={uiState}
   dom={{style:{flex:1},scrollEnabled:true}}
   onNavigationStateChange={async nav=>{setCanDomGoBack(Boolean(nav?.canGoBack));}}
   onSelectWallet={async rawId=>{
    const valid=validateWalletId(rawId);
    if(valid==='mwa'||(valid==='seeker'&&certified))setSelectedKind(valid);
   }}
   onLogin={async rawId=>{
    const target=rawId?validateWalletId(rawId):selectedKind;
    const chosen:WalletKind=target==='seeker'&&certified?'seeker':'mwa';
    setSelectedKind(chosen);
    await execute(()=>controller.login(walletProvider(chosen)));
   }}
   onDisconnect={async()=>{await execute(()=>controller.disconnect(),'Sesión cerrada.');}}
   onRefresh={async()=>{await execute(()=>controller.refresh());}}
   onStartPurchase={async rawPack=>{const pack=validatePackageId(rawPack);await execute(()=>controller.startPurchase(pack));}}
   onAbandonPurchase={async()=>{await execute(()=>controller.abandonPurchase());}}
   onResumePurchase={async()=>{await execute(()=>controller.resumePurchase());}}
   onQuotePurchase={async()=>{await execute(()=>controller.quotePurchase());}}
   onPayPurchase={async()=>{await execute(()=>controller.payPurchase(),'Pago enviado a Solana Devnet.');}}
   onRetryPurchaseBroadcast={async()=>{await execute(()=>controller.retryPurchaseBroadcast());}}
   onExpirePurchaseAbsent={async()=>{await execute(()=>controller.expirePurchaseAbsent());}}
   onReconcilePurchase={async()=>{await execute(()=>controller.reconcilePurchase());}}
   onPreparePrediction={async rawInput=>{const input=validatePredictionArgs(rawInput);await execute(()=>controller.preparePrediction(input));}}
   onPrepareClaim={async rawInput=>{const input=validateClaimArgs(rawInput);await execute(()=>controller.prepareClaim(input));}}
   onResumeIntent={async()=>{await execute(()=>controller.resumeIntent());}}
   onSignAndSubmitIntent={async()=>{await execute(()=>controller.signAndSubmitIntent());}}
   onReconcileIntent={async()=>{await execute(()=>controller.reconcileIntent());}}
  />
 </View>;
}
