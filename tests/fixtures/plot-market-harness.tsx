import {createRoot} from 'react-dom/client';
import {useEffect,useState} from 'react';
import {PlotMarketExperience} from '../../src/ui/plot-market-panel.js';
import type {ManagedWalletClient} from '../../src/plot/managed-wallet.js';
const params=new URLSearchParams(location.search),wallet=params.get('wallet')!;
localStorage.setItem('pointsToken','a'.repeat(64));
localStorage.setItem('plotLoginMethod',params.get('method')??'crossmint');
let calls=0;
const client:ManagedWalletClient={providerName:'Test wallet',executeInstructions:async()=>{calls++;(window as unknown as {plotTestCalls:number}).plotTestCalls=calls;return {hash:'2'.repeat(88)};},pay:async()=>({})};
function MarketHarness(){
 const [updates,setUpdates]=useState(0);
 useEffect(()=>{
  const update=()=>setUpdates(value=>value+1);
  window.addEventListener('plot-test-wallet-update',update);
  return()=>window.removeEventListener('plot-test-wallet-update',update);
 },[]);
 return <PlotMarketExperience wallet={wallet} canBet managed={{ready:true,wallet:params.get('managedWallet')??wallet,client:updates?{...client}:client}}/>;
}
createRoot(document.getElementById('root')!).render(<MarketHarness/>);
