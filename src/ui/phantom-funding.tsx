import {useEffect,useMemo,useState} from 'react';
import {getWallets} from '@wallet-standard/app';
import {Button} from './components/button.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from '../plot/packages.js';
import {SolPurchaseClient,formatSol,type SolPurchase} from '../plot/sol-purchase.js';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {apiSolBroadcaster} from '../plot/sol-broadcast.js';
import {plotTransport} from '../plot/plot-account-client.js';
import {track,trackFailure} from './lib/analytics.js';
import {browserStore as store,sessionToken as token} from './lib/session.js';

export {formatSol};

/**
 * The Phantom (SOL) half of the points purchase. The package is chosen in the shared purchase
 * panel; this part reviews the SOL quote, asks Phantom to sign once and reconciles the credit.
 */
export function PhantomPurchaseActions({selected,wallet,prices,onLocked}:{selected:NewPlotPackageId|null;wallet:string;prices:Record<string,string>;onLocked:(locked:boolean)=>void}){
 const [purchase,setPurchase]=useState<SolPurchase|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [adapter,setAdapter]=useState<PlotBrowserWallet|null>(null);
 useEffect(()=>{const sync=()=>{const found=plotBrowserWallets().find(w=>w.name.toLowerCase().includes('phantom'));setAdapter(found?new PlotBrowserWallet(found):null);};sync();const wallets=getWallets(),offRegister=wallets.on('register',sync),offUnregister=wallets.on('unregister',sync);return()=>{offRegister();offUnregister();};},[]);
 const client=useMemo(()=>wallet&&adapter?new SolPurchaseClient(store,plotTransport(location.origin,async()=>token()),`${location.origin}|${wallet}`,wallet,adapter,apiSolBroadcaster(location.origin,async()=>token())):null,[wallet,adapter]);
 useEffect(()=>{if(client)void client.state().then(setPurchase);},[client]);
 const active=!!purchase&&!['finalized','expired_absent'].includes(purchase.stage);
 useEffect(()=>{onLocked(active||busy);},[active,busy]);
 // A sent payment is confirmed on its own once Solana finalizes it; no button press needed.
 const confirming=!!purchase?.signature&&['signed','submitted'].includes(purchase.stage);
 useEffect(()=>{
  if(!confirming||!client)return;let live=true,timer:ReturnType<typeof setTimeout>|undefined;
  const tick=async()=>{if(!live)return;const value=await client.reconcile().catch(()=>null);if(!live)return;if(value?.stage==='finalized'){setPurchase(value);setError('');return;}timer=setTimeout(()=>void tick(),3000);};
  timer=setTimeout(()=>void tick(),3000);
  return()=>{live=false;if(timer)clearTimeout(timer);};
 },[confirming,purchase?.signature,client]);
 const run=async(fn:()=>Promise<unknown>,stage?:'prepare'|'sign')=>{if(busy||!client)return;setBusy(true);setError('');try{await fn();}catch(e){
  // A sent payment that is still confirming is not a failure.
  if(stage&&!(await client.state().catch(()=>null))?.signature)trackFailure('purchase',stage,e);
  setError(e instanceof Error?e.message:'Purchase failed.');}finally{setPurchase(await client.state().catch(()=>null));setBusy(false);}};
 const price=selected?prices[selected]:undefined;
 return <>
  {!active?<Button type="button" disabled={!client||!selected||!price||busy} onClick={()=>void run(async()=>{if(!selected)return;track('purchase_started',{package:selected,method:'sol'});await client!.start(crypto.randomUUID(),selected);const q=await client!.quote();if(q.quote?.lamports!==prices[selected])throw new Error('Price changed. Please review again.');},'prepare')}>{busy?'Processing…':'Review Phantom purchase'}</Button>
  :purchase.stage==='quoted'?<><p>Pay {purchase.quote?formatSol(purchase.quote.lamports):'—'} for {PLOT_PACKAGES[purchase.package as NewPlotPackageId]?.plot??''} PLOT.</p><div className="funding-actions"><Button type="button" disabled={busy} onClick={()=>void run(async()=>{
   if(purchase.quote&&Date.now()>=Date.parse(purchase.quote.expiresAt)){await client!.quote();throw new Error('The price had expired, so we updated it. Review it and confirm again.');}
   await client!.pay();await client!.reconcile();
  },'sign')}>Confirm with Phantom</Button><Button type="button" variant="secondary" disabled={busy} onClick={()=>void run(()=>client!.abandon())}>Cancel</Button></div></>
  :purchase.signature?<><p role="status">{purchase.broadcastOutcome==='preflight_rejected'?'Solana rejected the payment before it was sent. You were not charged.':'Payment sent. Confirming your PLOT on Solana… Do not send another payment.'}</p><div className="funding-actions"><Button type="button" disabled={busy} onClick={()=>void run(()=>client!.reconcile())}>Check payment</Button>{purchase.stage==='signed'&&purchase.broadcastOutcome==='preflight_rejected'?<Button type="button" variant="secondary" disabled={busy} onClick={()=>void run(()=>client!.quote())}>Prepare a new payment</Button>:purchase.stage==='signed'&&<Button type="button" variant="secondary" disabled={busy} onClick={()=>void run(async()=>{await client!.retryBroadcast();await client!.reconcile();})}>Retry same transaction</Button>}</div></>
  :<><p role="status">{busy?'Getting the price…':'We could not get the price of this purchase. You were not charged.'}</p><div className="funding-actions"><Button type="button" disabled={busy||!client} onClick={()=>void run(async()=>{await client!.resume();await client!.quote();})}>Try again</Button><Button type="button" variant="secondary" disabled={busy||!client} onClick={()=>void run(()=>client!.abandon())}>Cancel</Button></div></>}
  {purchase?.stage==='finalized'&&<p role="status">PLOT purchase confirmed.</p>}
  {!adapter&&<p className="funding-muted">Install Phantom and enable Solana Devnet.</p>}
  {adapter&&Object.keys(prices).length===0&&<p role="status" className="funding-muted">SOL purchases are not available yet.</p>}
  {error&&<p role="alert">{error}</p>}
 </>;
}
