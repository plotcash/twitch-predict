'use dom';
import {useMemo,useRef} from 'react';
import {useDOMImperativeHandle,type DOMImperativeFactory,type DOMProps} from 'expo/dom';
import '../../../public/points-ui.css';
import '../../../public/mobile-app.css';
import '../../../public/funding.css';
import {DomFonts,resolveDomAssetPrefix} from './dom-fonts';
import {PlotPhoneApp} from '../../../src/ui/plot-phone-app';
import type {
 PlotClaimInput,
 PlotPackageId,
 PlotPredictionInput,
 PlotUiActions,
 PlotUiState,
} from '../../../src/plot/ui-bridge';

export interface PlotDomHandle extends DOMImperativeFactory {
 handleBack:()=>void;
}

export default function PlotAppDom({
 ref,
 state,
 onNavigationStateChange,
 onSelectWallet,
 onLogin,
 onDisconnect,
 onRefresh,
 onStartPurchase,
 onAbandonPurchase,
 onResumePurchase,
 onQuotePurchase,
 onPayPurchase,
 onRetryPurchaseBroadcast,
 onExpirePurchaseAbsent,
 onReconcilePurchase,
 onPreparePrediction,
 onPrepareClaim,
 onResumeIntent,
 onSignAndSubmitIntent,
 onReconcileIntent,
}:{
 ref?:React.Ref<PlotDomHandle>;
 state:PlotUiState;
 onNavigationStateChange:(state:{canGoBack:boolean})=>Promise<void>;
 onSelectWallet:(walletId:string)=>Promise<void>;
 onLogin:(walletId?:string)=>Promise<void>;
 onDisconnect:()=>Promise<void>;
 onRefresh:()=>Promise<void>;
 onStartPurchase:(pack:PlotPackageId)=>Promise<void>;
 onAbandonPurchase:()=>Promise<void>;
 onResumePurchase:()=>Promise<void>;
 onQuotePurchase:()=>Promise<void>;
 onPayPurchase:()=>Promise<void>;
 onRetryPurchaseBroadcast:()=>Promise<void>;
 onExpirePurchaseAbsent:()=>Promise<void>;
 onReconcilePurchase:()=>Promise<void>;
 onPreparePrediction:(input:PlotPredictionInput)=>Promise<void>;
 onPrepareClaim:(input:PlotClaimInput)=>Promise<void>;
 onResumeIntent:()=>Promise<void>;
 onSignAndSubmitIntent:()=>Promise<void>;
 onReconcileIntent:()=>Promise<void>;
 dom?:DOMProps;
}){
 const detailControlRef=useRef<{handleBack:()=>boolean}|null>(null);

 useDOMImperativeHandle(ref??null,()=>({
  handleBack:()=>{
   detailControlRef.current?.handleBack();
  },
 }),[]);

 const actions:PlotUiActions=useMemo(()=>({
  selectWallet:onSelectWallet,
  login:onLogin,
  disconnect:onDisconnect,
  refresh:onRefresh,
  startPurchase:onStartPurchase,
  abandonPurchase:onAbandonPurchase,
  resumePurchase:onResumePurchase,
  quotePurchase:onQuotePurchase,
  payPurchase:onPayPurchase,
  retryPurchaseBroadcast:onRetryPurchaseBroadcast,
  expirePurchaseAbsent:onExpirePurchaseAbsent,
  reconcilePurchase:onReconcilePurchase,
  preparePrediction:onPreparePrediction,
  prepareClaim:onPrepareClaim,
  resumeIntent:onResumeIntent,
  signAndSubmitIntent:onSignAndSubmitIntent,
  reconcileIntent:onReconcileIntent,
 }),[
  onSelectWallet,
  onLogin,
  onDisconnect,
  onRefresh,
  onStartPurchase,
  onAbandonPurchase,
  onResumePurchase,
  onQuotePurchase,
  onPayPurchase,
  onRetryPurchaseBroadcast,
  onExpirePurchaseAbsent,
  onReconcilePurchase,
  onPreparePrediction,
  onPrepareClaim,
  onResumeIntent,
  onSignAndSubmitIntent,
  onReconcileIntent,
 ]);

 return <>
  <DomFonts/>
  <PlotPhoneApp
   state={state}
   actions={actions}
   baseUrl={resolveDomAssetPrefix()}
   detailControlRef={detailControlRef}
   onNavigationStateChange={({section,marketId})=>{
    void onNavigationStateChange({canGoBack:Boolean(marketId)||section!=='bets'});
   }}
  />
 </>;
}
