import {createRoot} from 'react-dom/client';
import {PlotPurchaseExperience} from '../../src/ui/plot-funding-panel.js';
import type {PollarActionClient} from '../../src/plot/pollar-actions.js';
const wallet=new URLSearchParams(location.search).get('wallet')!;
localStorage.setItem('pointsToken','a'.repeat(64));
const observed=window as unknown as {plotRampCalls:number;plotPayments:unknown[]};observed.plotRampCalls=0;observed.plotPayments=[];
const client:PollarActionClient={solana:{callProgram:async()=>({})},sendPayment:async params=>{observed.plotPayments.push(params);return {status:'success',hash:'2'.repeat(88)};}};
createRoot(document.getElementById('root')!).render(<PlotPurchaseExperience pollar={{isAuthenticated:true,verified:true,wallet,client,openRamp:()=>{observed.plotRampCalls++;}}}/>);
