import {createRoot} from 'react-dom/client';
import {UsdcPurchasePanel} from '../../src/ui/usdc-purchase-panel.js';
const params=new URLSearchParams(location.search),wallet=params.get('wallet')!,email=params.get('email')??undefined;
localStorage.setItem('pointsToken','a'.repeat(64));
const asset={id:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',symbol:'USDC',decimals:6};
createRoot(document.getElementById('root')!).render(<UsdcPurchasePanel asset={asset} wallet={wallet} managed={{ready:true,wallet,email}} checkout={order=><p data-testid="checkout">Checkout {order.orderId}</p>}/>);
