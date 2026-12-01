import {createRoot} from 'react-dom/client';
import {PlotPurchaseExperience} from '../../src/ui/plot-funding-panel.js';
import {NotSubmittedError,type ManagedWalletClient} from '../../src/plot/managed-wallet.js';
const params=new URLSearchParams(location.search),wallet=params.get('wallet')!;
// `rejectFirst=1`: the first confirmation fails without sending anything (e.g. an expired code).
let rejections=Number(params.get('rejectFirst')??0);
localStorage.setItem('pointsToken','a'.repeat(64));
const observed=window as unknown as {plotPayments:unknown[];plotRejected:number};observed.plotPayments=[];observed.plotRejected=0;
const client:ManagedWalletClient={providerName:'Test wallet',executeInstructions:async()=>({}),pay:async payment=>{if(rejections>0){rejections--;observed.plotRejected++;throw new NotSubmittedError('Confirmation expired.');}observed.plotPayments.push(payment);return {hash:'2'.repeat(88)};}};
createRoot(document.getElementById('root')!).render(<PlotPurchaseExperience managed={{ready:true,wallet,email:'buyer@example.com',client}} checkout={order=><p data-testid="checkout">Checkout {order.orderId}</p>}/>);
