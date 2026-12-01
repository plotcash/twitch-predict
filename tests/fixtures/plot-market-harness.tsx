import {createRoot} from 'react-dom/client';
import {PlotMarketExperience} from '../../src/ui/plot-market-panel.js';
import type {ManagedWalletClient} from '../../src/plot/managed-wallet.js';
const params=new URLSearchParams(location.search),wallet=params.get('wallet')!;
localStorage.setItem('pointsToken','a'.repeat(64));
localStorage.setItem('plotLoginMethod',params.get('method')??'crossmint');
let calls=0;
const client:ManagedWalletClient={providerName:'Test wallet',executeInstructions:async()=>{calls++;(window as unknown as {plotTestCalls:number}).plotTestCalls=calls;return {hash:'2'.repeat(88)};},pay:async()=>({})};
createRoot(document.getElementById('root')!).render(<PlotMarketExperience wallet={wallet} canBet managed={{ready:true,wallet:params.get('managedWallet')??wallet,client}}/>);
