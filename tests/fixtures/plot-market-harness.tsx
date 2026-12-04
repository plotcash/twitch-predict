import {createRoot} from 'react-dom/client';
import {useEffect,useState} from 'react';
import {PlotMarketExperience} from '../../src/ui/plot-market-panel.js';
import {NotSubmittedError,type ManagedWalletClient} from '../../src/plot/managed-wallet.js';
const originalFetch=window.fetch.bind(window);window.fetch=(input,init)=>String(input).endsWith('/api/plot/v1/config')?Promise.resolve(Response.json({id:'solana-devnet',network:'devnet',execution:'solana',asset:{id:'PLOT',symbol:'PLOT',decimals:0},program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'})):originalFetch(input,init);
const params=new URLSearchParams(location.search),wallet=params.get('wallet')!;
localStorage.setItem('pointsToken','a'.repeat(64));
localStorage.setItem('plotLoginMethod',params.get('method')??'crossmint');
const status=(params.get('status')??'ready') as 'ready'|'logged-out'|'disabled';
let calls=0,declines=Number(params.get('decline')??0);
const client:ManagedWalletClient={providerName:'Test wallet',executeInstructions:async()=>{if(declines-->0)throw new NotSubmittedError('Declined.');calls++;(window as unknown as {plotTestCalls:number}).plotTestCalls=calls;return {hash:'2'.repeat(88)};},pay:async()=>({})};
function MarketHarness(){
 const [updates,setUpdates]=useState(0);
 useEffect(()=>{
  const update=()=>setUpdates(value=>value+1);
  window.addEventListener('plot-test-wallet-update',update);
  return()=>window.removeEventListener('plot-test-wallet-update',update);
 },[]);
 return <PlotMarketExperience wallet={wallet} canBet initialQuery={params.get('channel')??''} managed={status==='ready'?{ready:true,wallet:params.get('managedWallet')??wallet,client:updates?{...client}:client}:{ready:false,client:null,status}}/>;
}
createRoot(document.getElementById('root')!).render(<MarketHarness/>);
