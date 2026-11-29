import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {getWallets} from '@wallet-standard/app';
import {PublicKey} from '@solana/web3.js';
import {PlotClientController} from '../plot/client-controller.js';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {
 validateClaimArgs,
 validatePackageId,
 validatePredictionArgs,
 validateWalletId,
 type PlotUiActions,
 type PlotUiState,
} from '../plot/ui-bridge.js';
import {PollarProvider} from '@pollar/react';
import {PlotPhoneApp,type PlotSection} from './plot-phone-app.js';

declare const __PLOT_PROGRAM_ID__:string;
declare const __PLOT_MINT__:string;

const PROGRAM_ID=typeof __PLOT_PROGRAM_ID__==='string'&&__PLOT_PROGRAM_ID__?__PLOT_PROGRAM_ID__:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C';
const MINT_ID=typeof __PLOT_MINT__==='string'&&__PLOT_MINT__?__PLOT_MINT__:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE';

const browserStore={
 async getItem(k:string){return localStorage.getItem(k);},
 async setItem(k:string,v:string){localStorage.setItem(k,v);},
 async deleteItem(k:string){localStorage.removeItem(k);},
};

function signingPolicy(){
 return {program:new PublicKey(PROGRAM_ID),mint:new PublicKey(MINT_ID)};
}

function initialSectionFromHash():PlotSection {
 return location.hash==='#balance'?'wallet':location.hash==='#profile'?'profile':'bets';
}

function PlotWebRoot(){
 const [wallets,setWallets]=useState(plotBrowserWallets);
 const [selectedWalletId,setSelectedWalletId]=useState('wallet-0');
 const [loadingMarkets,setLoadingMarkets]=useState(true);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const [pollarKey,setPollarKey]=useState<string|null>(null);

 const controller=useMemo(()=>new PlotClientController({
  base:location.origin,
  sessionStore:browserStore,
  stateStore:browserStore,
  signingPolicy,
  randomId:()=>crypto.randomUUID(),
 }),[]);

 const [snapshot,setSnapshot]=useState(()=>controller.snapshot());

 useEffect(()=>{
  let live=true;
  fetch('/api/pollar/config',{headers:{accept:'application/json'}})
   .then(async response=>response.ok?await response.json() as {publishableKey?:string}:null)
   .then(config=>{if(live)setPollarKey(config?.publishableKey?.startsWith('pub_')?config.publishableKey:null);})
   .catch(()=>{if(live)setPollarKey(null);});
  return()=>{live=false;};
 },[]);
 const detailRef=useRef<{handleBack:()=>boolean}|null>(null);

 useEffect(()=>{
  const syncWallets=()=>{
   const next=plotBrowserWallets();
   setWallets(next);
   setSelectedWalletId(prev=>{
    const index=Number(prev.replace(/^wallet-/,''));
    return Number.isInteger(index)&&index>=0&&index<next.length?prev:'wallet-0';
   });
  };
  syncWallets();
  const registry=getWallets();
  const offRegister=registry.on('register',syncWallets);
  const offUnregister=registry.on('unregister',syncWallets);
  window.addEventListener('focus',syncWallets);
  return()=>{
   offRegister();
   offUnregister();
   window.removeEventListener('focus',syncWallets);
  };
 },[]);

 useEffect(()=>{
  let active=true;
  controller.loadPublic()
   .then(next=>{if(active)setSnapshot(next);})
   .catch(()=>{if(active)setError('No se pudieron consultar los mercados PLOT.');})
   .finally(()=>{if(active)setLoadingMarkets(false);});
  return()=>{active=false;};
 },[controller]);

 useEffect(()=>{
  const onPopState=()=>{detailRef.current?.handleBack();};
  window.addEventListener('popstate',onPopState);
  return()=>window.removeEventListener('popstate',onPopState);
 },[]);

 const execute=useCallback(async(work:()=>Promise<ReturnType<PlotClientController['snapshot']>>,feedback='')=>{
  setBusy(true);
  setError('');
  setMessage('');
  try{
   const next=await work();
   setSnapshot(next);
   if(feedback)setMessage(feedback);
  }catch(e){
   setError(e instanceof Error?e.message:'No se pudo completar la solicitud.');
   try{setSnapshot(await controller.refresh());}catch{/* Keep original error and persisted local state. */}
  }finally{
   setBusy(false);
  }
 },[controller]);

 const walletOptions=useMemo(()=>wallets.map((w,index)=>({id:`wallet-${index}`,name:w.name})),[wallets]);

 const actions:PlotUiActions=useMemo(()=>({
  async selectWallet(id){
   setSelectedWalletId(validateWalletId(id));
  },
  async login(id){
   const targetId=id?validateWalletId(id):selectedWalletId;
   const index=Number(targetId.replace(/^wallet-/,''));
   const selected=wallets[index]??wallets[0];
   if(!selected)throw new Error('Elegí una wallet compatible con Devnet.');
   await execute(()=>controller.login(new PlotBrowserWallet(selected)));
  },
  async loginWithSession(session){
   await execute(()=>controller.loginWithSession(session),'Sesión iniciada con Pollar.');
  },
  async disconnect(){
   await execute(()=>controller.disconnect(),'Sesión cerrada.');
  },
  async refresh(){
   await execute(()=>controller.refresh());
  },
  async startPurchase(pack,currency){
   await execute(()=>controller.startPurchase(validatePackageId(pack),currency));
  },
  async abandonPurchase(){
   await execute(()=>controller.abandonPurchase());
  },
  async resumePurchase(){
   await execute(()=>controller.resumePurchase());
  },
  async quotePurchase(){
   await execute(()=>controller.quotePurchase());
  },
  async payPurchase(){
   await execute(()=>controller.payPurchase(),'Pago enviado a Solana Devnet.');
  },
  async retryPurchaseBroadcast(){
   await execute(()=>controller.retryPurchaseBroadcast());
  },
  async expirePurchaseAbsent(){
   await execute(()=>controller.expirePurchaseAbsent());
  },
  async reconcilePurchase(){
   await execute(()=>controller.reconcilePurchase());
  },
  async preparePrediction(input){
   await execute(()=>controller.preparePrediction(validatePredictionArgs(input)));
  },
  async prepareClaim(input){
   await execute(()=>controller.prepareClaim(validateClaimArgs(input)));
  },
  async resumeIntent(){
   await execute(()=>controller.resumeIntent());
  },
  async signAndSubmitIntent(){
   await execute(()=>controller.signAndSubmitIntent());
  },
  async reconcileIntent(){
   await execute(()=>controller.reconcileIntent());
  },
 }),[controller,execute,selectedWalletId,wallets]);

 let signingOk=true;
 try{signingPolicy();}catch{signingOk=false;}

 const uiState:PlotUiState={
  configured:true,
  signingConfigured:signingOk,
  wallets:walletOptions,
  selectedWalletId,
  wallet:snapshot.wallet,
  readOnly:snapshot.readOnly,
  account:snapshot.account,
  markets:snapshot.markets,
  packages:snapshot.packages,
  usdcEnabled:snapshot.usdcEnabled,
  purchase:snapshot.purchase,
  intent:snapshot.intent,
  loadingMarkets,
  busy,
  error,
  message,
 };

 const app=<PlotPhoneApp
  state={uiState}
  actions={actions}
  pollarEnabled={!!pollarKey}
  baseUrl="/"
  initialSection={initialSectionFromHash()}
  initialMarket={new URLSearchParams(location.search).get('market')??''}
  detailControlRef={detailRef}
  onNavigationStateChange={({section,marketId})=>{
   const url=new URL(location.href);
   if(marketId)url.searchParams.set('market',marketId);
   else url.searchParams.delete('market');
   url.hash=section==='wallet'?'balance':section==='profile'?'profile':'markets';
   if(url.href!==location.href)history.replaceState(null,'',url);
  }}
 />;
 return pollarKey?<PollarProvider client={{apiKey:pollarKey}}>{app}</PollarProvider>:app;
}

createRoot(document.getElementById('plot-market-root')!).render(<PlotWebRoot/>);
