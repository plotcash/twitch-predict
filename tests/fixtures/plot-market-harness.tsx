import {createRoot} from 'react-dom/client';
import {PlotMarketExperience} from '../../src/ui/plot-market-panel.js';
import type {PollarActionClient} from '../../src/plot/pollar-actions.js';
const wallet=new URLSearchParams(location.search).get('wallet')!;
localStorage.setItem('pointsToken','a'.repeat(64));
localStorage.setItem('plotLoginMethod',new URLSearchParams(location.search).get('method')??'pollar');
let calls=0;
const client:PollarActionClient={solana:{callProgram:async()=>{calls++;(window as unknown as {plotTestCalls:number}).plotTestCalls=calls;return {hash:'2'.repeat(88),status:'success'};}},sendPayment:async()=>({})};
createRoot(document.getElementById('root')!).render(<PlotMarketExperience wallet={wallet} canBet pollar={{isAuthenticated:true,verified:true,wallet:new URLSearchParams(location.search).get('pollarWallet')??wallet,client}}/>);
