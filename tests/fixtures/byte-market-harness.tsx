import {createRoot} from 'react-dom/client';
import {PlotMarketExperience} from '../../src/ui/plot-market-panel.js';
import type {ManagedInstruction,ManagedWalletClient} from '../../src/plot/managed-wallet.js';
const originalFetch=window.fetch.bind(window);window.fetch=(input,init)=>String(input).endsWith('/api/plot/v1/config')?Promise.resolve(Response.json({id:'solana-devnet',network:'devnet',execution:'solana',asset:{id:'PLOT',symbol:'PLOT',decimals:0},program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'})):originalFetch(input,init);
const params=new URLSearchParams(location.search),wallet=params.get('wallet')!,method=params.get('method')??'crossmint';
localStorage.setItem('pointsToken','a'.repeat(64));
localStorage.setItem('plotLoginMethod',method);
// Every instruction the wallet is asked to sign; a validated Byte bet adds exactly one.
const instructions:ManagedInstruction[]=[];(window as unknown as {byteTestInstructions:ManagedInstruction[]}).byteTestInstructions=instructions;
const client:ManagedWalletClient={providerName:'Test wallet',executeInstructions:async(list,{onPrepared})=>{
 instructions.push(...list);
 await onPrepared?.('provider-tx');
 return {hash:'3'.repeat(88)};
},pay:async()=>({})};
createRoot(document.getElementById('root')!).render(<PlotMarketExperience wallet={wallet} canBet managed={method==='phantom'?{ready:false,client:null}:{ready:true,wallet,client,email:'buyer@example.com',checkout:order=><p data-testid="checkout">Checkout {order.orderId}</p>}}/>);
