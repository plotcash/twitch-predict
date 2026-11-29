import {useEffect,useMemo,useState} from 'react';
import {getWallets} from '@wallet-standard/app';
import {Button} from './components/button.js';
import {PhoneGlass} from './components/phone-glass.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from '../plot/packages.js';
import {SolPurchaseClient,formatSol,type SolPurchase} from '../plot/sol-purchase.js';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {apiSolBroadcaster} from '../plot/sol-broadcast.js';
import {plotTransport} from '../../mobile/src/lib/plot-account-client.js';

const store={getItem:async(k:string)=>localStorage.getItem(k),setItem:async(k:string,v:string)=>localStorage.setItem(k,v),deleteItem:async(k:string)=>localStorage.removeItem(k)};
export function PhantomFunding(){
 const [wallet,setWallet]=useState(''),[selected,setSelected]=useState<NewPlotPackageId>('plot-1000'),[purchase,setPurchase]=useState<SolPurchase|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[prices,setPrices]=useState<Record<string,string>>({});
 const [adapter,setAdapter]=useState<PlotBrowserWallet|null>(null);
 useEffect(()=>{const sync=()=>{const found=plotBrowserWallets().find(w=>w.name.toLowerCase().includes('phantom'));setAdapter(found?new PlotBrowserWallet(found):null);};sync();const wallets=getWallets(),offRegister=wallets.on('register',sync),offUnregister=wallets.on('unregister',sync);return()=>{offRegister();offUnregister();};},[]);
 const token=()=>localStorage.getItem('pointsToken')??'';
 const client=useMemo(()=>wallet&&adapter?new SolPurchaseClient(store,plotTransport(location.origin,async()=>token()),`${location.origin}|${wallet}`,wallet,adapter,apiSolBroadcaster(location.origin,async()=>token())):null,[wallet,adapter]);
 useEffect(()=>{void Promise.all([fetch('/api/points/me',{headers:{Authorization:`Bearer ${token()}`}}).then(r=>r.ok?r.json():null),fetch('/api/plot/v1/packages').then(r=>r.ok?r.json():null)]).then(([account,offers])=>{setWallet(account?.wallet??'');if(offers?.network==='devnet'&&offers?.solEnabled)setPrices(Object.fromEntries((offers.packages??[]).filter((p:{id:string;lamports:string|null})=>p.lamports).map((p:{id:string;lamports:string})=>[p.id,p.lamports])));});},[]);
 useEffect(()=>{if(client)void client.state().then(setPurchase);},[client]);
 const run=async(fn:()=>Promise<unknown>)=>{if(busy||!client)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'Purchase failed.');}finally{setPurchase(await client.state().catch(()=>null));setBusy(false);}};
 const active=purchase&&!['finalized','expired_absent'].includes(purchase.stage);
 return <PhoneGlass className="funding-panel"><section aria-label="Buy with Phantom"><h2>Buy with Phantom</h2><p>Pay with SOL on Solana Devnet.</p><fieldset disabled={!!active||busy}><legend>Choose a package</legend>{Object.entries(PLOT_PACKAGES).map(([id,p])=><label key={id}><input type="radio" name="phantom-package" checked={selected===id} onChange={()=>setSelected(id as NewPlotPackageId)}/>{p.plot} PLOT {prices[id]?`· ${formatSol(prices[id])}`:'· price unavailable'}</label>)}</fieldset>
 {!active?<Button disabled={!client||!prices[selected]||busy} onClick={()=>void run(async()=>{await client!.start(crypto.randomUUID(),selected);const q=await client!.quote();if(q.quote?.lamports!==prices[selected])throw new Error('Price changed. Please review again.');})}>Review Phantom purchase</Button>:purchase.stage==='quoted'?<><p>Pay {purchase.quote?formatSol(purchase.quote.lamports):'—'} for {PLOT_PACKAGES[purchase.package as NewPlotPackageId]?.plot??''} PLOT.</p><Button disabled={busy} onClick={()=>void run(async()=>{await client!.pay();await client!.reconcile();})}>Confirm with Phantom</Button><Button disabled={busy} onClick={()=>void run(()=>client!.abandon())}>Cancel</Button></>:purchase.signature?<><p>Payment pending confirmation. Do not send another payment.</p><Button disabled={busy} onClick={()=>void run(()=>client!.reconcile())}>Check payment</Button>{purchase.stage==='signed'&&<Button disabled={busy} onClick={()=>void run(async()=>{await client!.retryBroadcast();await client!.reconcile();})}>Retry same transaction</Button>}</>:<p role="status">Purchase pending. Please review before paying again.</p>}
 {purchase?.stage==='finalized'&&<p role="status">PLOT purchase confirmed.</p>}{!adapter&&<p>Install Phantom and enable Solana Devnet.</p>}{error&&<p role="alert">{error}</p>}
 </section></PhoneGlass>;
}
