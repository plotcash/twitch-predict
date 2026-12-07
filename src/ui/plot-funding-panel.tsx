import {LoadingState} from './components/list-state.js';
import {plotAsset} from '../markets/amount.js';
import type {Asset,PurchaseOffer} from '../markets/provider.js';
import {useMarketProvider} from './use-market-provider.js';
import {ProviderPurchasePanel} from './provider-purchase-panel.js';
import {UsdcPurchasePanel} from './usdc-purchase-panel.js';
import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Button} from './components/button.js';
import {Sheet} from './components/sheet.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from '../plot/packages.js';
import {ManagedPurchaseClient,NotSubmittedError,type ManagedWalletClient} from '../plot/managed-wallet.js';
import type {SolPurchase} from '../plot/sol-purchase.js';
import {plotTransport} from '../plot/plot-account-client.js';
import {FundingPackages} from './funding-packages.js';
import {PhantomPurchaseActions,formatSol} from './phantom-funding.js';
import {track,trackFailure} from './lib/analytics.js';
import {useManagedWallet,type OnrampOrder} from './managed-wallet-provider.js';

export type {OnrampOrder};
const USDC_DEVNET='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const store={getItem:async(k:string)=>localStorage.getItem(k),setItem:async(k:string,v:string)=>localStorage.setItem(k,v),deleteItem:async(k:string)=>localStorage.removeItem(k)};
const token=()=>localStorage.getItem('pointsToken');
const usdc=(id:NewPlotPackageId)=>`${Number(PLOT_PACKAGES[id].usdc)/1_000_000} USDC`;
type Managed={ready:boolean;wallet?:string;email?:string;client:ManagedWalletClient|null};
type Method='usdc'|'sol';
type Offers={usdc:boolean;sol:Record<string,string>;catalog?:PurchaseOffer[]};

/** Asks our server for a card top-up of what the wallet lacks for the package (server reads the balance). */
export async function requestOnrampOrder(pack:NewPlotPackageId,receiptEmail:string|undefined,request:typeof fetch=fetch):Promise<OnrampOrder>{
 if(!receiptEmail)throw new Error('We need your account email for the receipt. Sign in again with Google or email.');
 const response=await request('/api/onramp/orders',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token()??''}`},body:JSON.stringify({package:pack,receiptEmail})});
 const body=await response.json().catch(()=>({})) as Partial<OnrampOrder>&{error?:string};
 if(!response.ok||typeof body.orderId!=='string'||typeof body.clientSecret!=='string'||typeof body.amountUsd!=='string'||typeof body.amountUsdc!=='string')throw new Error(body.error??'Could not start the card top-up.');
 return {orderId:body.orderId,clientSecret:body.clientSecret,amountUsd:body.amountUsd,amountUsdc:body.amountUsdc};
}

/** The session wallet's devnet USDC, in base units, read on chain by our server. */
export async function usdcBalance(request:typeof fetch=fetch):Promise<bigint>{
 const response=await request('/api/managed-wallet/usdc-balance',{headers:{accept:'application/json',Authorization:`Bearer ${token()??''}`}});
 const body=await response.json().catch(()=>null) as {units?:unknown}|null;
 if(!response.ok||typeof body?.units!=='string'||!/^[0-9]{1,20}$/.test(body.units))throw new Error('Could not check your USDC balance.');
 return BigInt(body.units);
}

/** Closing never cancels a paid order. */
function OnrampSheet({order,pack,waiting,onClose,children}:{order:OnrampOrder;pack:NewPlotPackageId;waiting:boolean;onClose:()=>void;children:ReactNode}){
 return <Sheet label="Pay by card" title={`Pay ${order.amountUsd} USD by card`} className="onramp-sheet" onClose={onClose}>
  <p className="funding-muted">You need {order.amountUsdc} more USDC for {PLOT_PACKAGES[pack].plot} PLOT. Crossmint charges your card (fees included) and sends the USDC to your Plot wallet on Solana Devnet. The purchase continues on its own when it arrives.</p>
  <div className="onramp-frame">{children}</div>
  {waiting&&<p role="status" className="funding-muted">Waiting for your USDC…</p>}
 </Sheet>;
}

const POLL_MS=4000,WAIT_MS=30*60_000,CONFIRM_POLL_MS=3000,CONFIRM_SLOW_MS=3*60_000;
type TopUp={order:OnrampOrder;pack:NewPlotPackageId;since:number};
/** A card top-up in flight, per wallet, so a reload or a closed tab still finishes the purchase. */
const topUpKey=(wallet:string)=>`plot.usdc.topup.v1.${location.origin}|${wallet}`;
const loadTopUp=(wallet:string):TopUp|null=>{try{const value=JSON.parse(localStorage.getItem(topUpKey(wallet))??'null') as TopUp|null;return value&&value.pack in PLOT_PACKAGES&&typeof value.since==='number'&&Date.now()-value.since<WAIT_MS?value:null;}catch{return null;}};
const saveTopUp=(wallet:string,value:TopUp|null)=>{try{if(value)localStorage.setItem(topUpKey(wallet),JSON.stringify(value));else localStorage.removeItem(topUpKey(wallet));}catch{/* storage unavailable: the purchase then only resumes in this tab */}};

/**
 * The USDC half: one Buy button. When the wallet lacks USDC it opens Crossmint's card checkout for
 * the missing amount, waits for the USDC to land, then continues the same purchase.
 */
function ManagedPurchaseActions({selected,managed,accountWallet,offered,checkout,onLocked}:{selected:NewPlotPackageId|null;managed:Managed;accountWallet:string;offered:boolean;checkout:(order:OnrampOrder)=>ReactNode;onLocked:(locked:boolean)=>void}){
 const {ready:session,wallet,client}=managed;
 const [loaded,setLoaded]=useState(false),[order,setOrder]=useState<SolPurchase|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [topUp,setTopUpState]=useState<TopUp|null>(null),[waiting,setWaiting]=useState(false);
 const setTopUp=(value:TopUp|null)=>{setTopUpState(value);if(wallet)saveTopUp(wallet,value);};
 // Resume a card top-up started before a reload: keep waiting for the USDC, then buy.
 useEffect(()=>{if(wallet){const pending=loadTopUp(wallet);setTopUpState(pending);if(pending)setWaiting(true);}},[wallet]);
 const purchase=useMemo(()=>wallet&&client?new ManagedPurchaseClient(store,plotTransport(location.origin,async()=>token()??''),`${location.origin}|${wallet}`,wallet,client,'USDC',USDC_DEVNET):null,[wallet,client]);
 // On load, an ambiguous send (no signature) asks the provider first: it may be provably unsent.
 useEffect(()=>{let live=true;setLoaded(false);if(!purchase)return;void purchase.state().then(async value=>value?.stage==='submitted'&&!value.signature?await purchase.recover().catch(()=>value):value).then(value=>{if(live){setOrder(value);setLoaded(true);}}).catch(()=>{if(live)setError('Could not recover the pending purchase.');});return()=>{live=false;};},[purchase]);
 const usable=offered&&session&&!!wallet&&wallet===accountWallet&&!!purchase&&loaded;
 const active=!!order&&!['finalized','expired_absent'].includes(order.stage);
 useEffect(()=>{onLocked(active||busy||!!topUp);},[active,busy,topUp]);
 const payOnce=async(pack:NewPlotPackageId)=>{
  if(!purchase)return;
  await purchase.start(crypto.randomUUID(),pack);const quoted=await purchase.quote();if(quoted.quote?.lamports!==PLOT_PACKAGES[pack].usdc)throw new Error('The received price does not match the package.');await purchase.pay();await purchase.reconcile().catch(()=>{/* not final yet: the confirmation poller finishes it */});
 };
 // Nothing reached the network (expired or rejected confirmation): drop that order and try once more.
 const pay=async(pack:NewPlotPackageId)=>{
  try{await payOnce(pack);}
  catch(error){
   if(!(error instanceof NotSubmittedError)||!purchase)throw error;
   const stale=await purchase.state();if(stale&&['creating','pending','quoted'].includes(stale.stage))await purchase.abandon();
   await payOnce(pack);
  }
 };
 const buy=async()=>{
  if(!purchase||!selected||busy||!usable||active||topUp)return;
  track('purchase_started',{package:selected,method:'usdc'});
  let stage:'start'|'prepare'='start';
  setBusy(true);setError('');try{
   // Not enough USDC: top up only the difference by card, then this same purchase resumes.
   if(await usdcBalance()<BigInt(PLOT_PACKAGES[selected].usdc)){setTopUp({order:await requestOnrampOrder(selected,managed.email),pack:selected,since:Date.now()});track('card_checkout_opened',{package:selected});return;}
   stage='prepare';
   await pay(selected);
  }catch(e){trackFailure('purchase',stage,e);setError(e instanceof Error?e.message:'Could not complete the purchase.');}finally{setOrder(await purchase.state().catch(()=>null));setBusy(false);}
 };
 // While a top-up is open (or just closed), poll the on-chain balance and resume once it covers the package.
 useEffect(()=>{
  if(!topUp||!purchase)return;let live=true,timer:ReturnType<typeof setTimeout>|undefined;
  const tick=async()=>{
   if(!live)return;
   if(Date.now()-topUp.since>WAIT_MS){setTopUp(null);setWaiting(false);setError('The card USDC has not arrived yet. When it does, tap Buy and the purchase will use that balance.');return;}
   const balance=await usdcBalance().catch(()=>null);
   if(!live)return;
   if(balance!==null&&balance>=BigInt(PLOT_PACKAGES[topUp.pack].usdc)){
    setTopUp(null);setWaiting(false);setBusy(true);setError('');
    try{await pay(topUp.pack);}catch(e){trackFailure('purchase','prepare',e);setError(e instanceof Error?e.message:'Could not complete the purchase.');}finally{setOrder(await purchase.state().catch(()=>null));setBusy(false);}
    return;
   }
   timer=setTimeout(()=>void tick(),POLL_MS);
  };
  timer=setTimeout(()=>void tick(),POLL_MS);
  return()=>{live=false;if(timer)clearTimeout(timer);};
 },[topUp,purchase]);
 // A resumed top-up starts with the sheet closed; a new one opens it.
 const [sheetOpen,setSheetOpen]=useState(false);
 const opened=useRef('');
 useEffect(()=>{if(topUp&&opened.current!==topUp.order.orderId){opened.current=topUp.order.orderId;setSheetOpen(!waiting);}},[topUp]);
 // After a cancelled confirmation the order is back to "quoted": the same quote can be paid again.
 // An expired quote is discarded and the same package is bought again with a fresh one.
 const retry=async()=>{if(!purchase||busy)return;setBusy(true);setError('');try{
  const current=await purchase.state();
  if(current?.quote&&Date.now()>=Date.parse(current.quote.expiresAt)){await purchase.abandon();await pay(current.package as NewPlotPackageId);}
  else{await purchase.pay();await purchase.reconcile().catch(()=>{/* not final yet: the confirmation poller finishes it */});}
 }catch(e){trackFailure('purchase','sign',e);setError(e instanceof Error?e.message:'Could not complete the purchase.');}finally{setOrder(await purchase.state().catch(()=>null));setBusy(false);}};
 // Ambiguous send: ask the provider again; with a signature, verify it on chain.
 const check=async()=>{if(!purchase||busy)return;setBusy(true);setError('');try{const value=await purchase.recover();if(value?.signature)await purchase.reconcile();else if(value?.stage==='submitted')setError('Crossmint has not confirmed the transfer yet. Wait a few seconds and check again.');}catch(e){setError(e instanceof Error?e.message:'Could not check the payment.');}finally{setOrder(await purchase.state().catch(()=>null));setBusy(false);}};
 // A sent payment needs Solana finality twice (the USDC transfer, then the PLOT credit). Wait for
 // both without asking the viewer to press anything; offer a manual check only if it takes too long.
 const confirming=!!order?.signature&&['signed','submitted'].includes(order.stage);
 const [slow,setSlow]=useState(false);
 useEffect(()=>{
  if(!confirming||!purchase)return;let live=true,timer:ReturnType<typeof setTimeout>|undefined;const started=Date.now();setSlow(false);
  const tick=async()=>{
   if(!live)return;
   const value=await purchase.reconcile().catch(()=>null);
   if(!live)return;
   if(value?.stage==='finalized'){setOrder(value);setError('');return;}
   if(Date.now()-started>CONFIRM_SLOW_MS)setSlow(true);
   timer=setTimeout(()=>void tick(),CONFIRM_POLL_MS);
  };
  timer=setTimeout(()=>void tick(),CONFIRM_POLL_MS);
  return()=>{live=false;if(timer)clearTimeout(timer);};
 },[confirming,order?.signature,purchase]);
 const reconcile=async()=>{if(!purchase||busy)return;setBusy(true);setError('');try{await purchase.reconcile();}catch(e){setError(e instanceof Error?e.message:'The payment is still pending.');}finally{setOrder(await purchase.state().catch(()=>null));setBusy(false);}};
 const cancel=async()=>{if(!purchase||busy)return;setBusy(true);try{await purchase.abandon();setOrder(null);setError('');}catch(e){setError(e instanceof Error?e.message:'Could not cancel.');}finally{setBusy(false);}};
 const label=busy?'Processing…':selected?`Buy ${PLOT_PACKAGES[selected].plot} PLOT · ${usdc(selected)}`:'Buy points';
 return <>
  {topUp?<div className="funding-actions">
   <p role="status">Waiting for your card payment. The purchase continues when the USDC arrives.</p>
   {!sheetOpen&&<Button type="button" onClick={()=>setSheetOpen(true)}>Continue card payment</Button>}
   <Button type="button" variant="secondary" onClick={()=>{setTopUp(null);setWaiting(false);}}>Stop waiting</Button>
  </div>
  :!active?<Button type="button" disabled={!usable||!selected||busy} onClick={()=>void buy()}>{label}</Button>
  :confirming?<><p role="status">Payment sent. Confirming your PLOT on Solana… this takes a few seconds.</p>{slow&&<Button type="button" variant="secondary" disabled={busy} onClick={()=>void reconcile()}>Check purchase</Button>}</>
  :order?.stage==='quoted'?<div className="funding-actions"><Button type="button" disabled={busy} onClick={()=>void retry()}>{busy?'Processing…':'Retry payment'}</Button><Button type="button" variant="secondary" disabled={busy} onClick={()=>void cancel()}>Cancel unsigned purchase</Button></div>
  :order&&['creating','pending'].includes(order.stage)?<Button type="button" disabled={busy} onClick={()=>void cancel()}>Cancel unsigned purchase</Button>
  :<><p role="status">The transfer is pending review. Do not pay again until it is checked.</p>{order?.providerRef&&<Button type="button" disabled={busy} onClick={()=>void check()}>{busy?'Checking…':'Check purchase'}</Button>}</>}
  {!offered&&<p role="status" className="funding-muted">PLOT purchases are not available yet.</p>}
  {offered&&!usable&&<p role="status" className="funding-muted">Sign in with Google or email to buy points with USDC.</p>}
  {offered&&usable&&!active&&!topUp&&<p className="funding-muted">If your wallet is short on USDC, you can pay by card.</p>}
  {order?.stage==='finalized'&&<p role="status">Purchase confirmed.</p>}{error&&<p role="alert">{error}</p>}
  {topUp&&sheetOpen&&<OnrampSheet order={topUp.order} pack={topUp.pack} waiting={waiting} onClose={()=>{setSheetOpen(false);setWaiting(true);}}>{checkout(topUp.order)}</OnrampSheet>}
 </>;
}

/**
 * One "Buy points" panel: choose a package, choose how to pay (USDC from the Google/email wallet,
 * or SOL with Phantom), then one primary action. Mobile first: everything stacks in one card.
 */
export function PlotPurchaseExperience({managed,checkout,asset=plotAsset}:{managed:Managed;checkout:(order:OnrampOrder)=>ReactNode;asset?:Asset}){
 const [selected,setSelected]=useState<NewPlotPackageId|null>(null),[chosen,setChosen]=useState<Method|null>(null);
 const [offers,setOffers]=useState<Offers>({usdc:false,sol:{}}),[accountWallet,setAccountWallet]=useState('');
 const [locked,setLocked]=useState<Record<Method,boolean>>({usdc:false,sol:false});
 useEffect(()=>{let live=true;void Promise.all([fetch('/api/plot/v1/packages').then(async r=>r.ok?r.json():null),fetch('/api/account/me',{headers:{Authorization:`Bearer ${token()??''}`}}).then(async r=>r.ok?r.json():null)]).then(([available,account])=>{
  if(!live)return;setAccountWallet(account?.wallet??'');
  const devnet=available?.network==='devnet',packages=(available?.packages??[]) as {id:string;plot?:string;usdc?:string;lamports?:string|null}[];
  const usdcOk=devnet&&available?.usdcEnabled===true&&Object.entries(PLOT_PACKAGES).every(([id,p])=>packages.some(x=>x.id===id&&x.plot===p.plot&&x.usdc===p.usdc));
  const sol=devnet&&available?.solEnabled?Object.fromEntries(packages.filter(p=>p.lamports).map(p=>[p.id,p.lamports as string])):{};
  setOffers({usdc:usdcOk,sol,catalog:Array.isArray(available?.offers)?available.offers:undefined});
 }).catch(()=>{if(live)setOffers({usdc:false,sol:{}});});return()=>{live=false;};},[]);
 // Until the viewer picks, pay the way they signed in: Google/email → USDC, otherwise Phantom.
 const method:Method=chosen??(managed.ready||managed.wallet||localStorage.getItem('plotLoginMethod')==='crossmint'?'usdc':'sol');
 const busy=locked.usdc||locked.sol;
 const packages=(offers.catalog??Object.entries(PLOT_PACKAGES).map(([id,p])=>({id,amount:p.plot,methods:[]})))
  .filter(offer=>Object.hasOwn(PLOT_PACKAGES,offer.id)&&PLOT_PACKAGES[offer.id as NewPlotPackageId].plot===offer.amount)
  .map(offer=>({...offer,id:offer.id as NewPlotPackageId}));
 const price=(id:NewPlotPackageId)=>packages.find(pack=>pack.id===id)?.methods.find(item=>item.id===method)?.price??(method==='usdc'?usdc(id):offers.sol[id]?formatSol(offers.sol[id]):'Price unavailable');
 const lock=(m:Method)=>(value:boolean)=>setLocked(current=>current[m]===value?current:{...current,[m]:value});
 return <section className="phone-funding funding-page" aria-label="Your points"><h2 className="funding-title">Your points</h2><div className="funding-layout"><Glass className="funding-panel"><h2>Buy points</h2>
  <FundingPackages name="plot-package" selected={selected} onSelect={setSelected} disabled={busy} price={price} packages={packages} asset={asset}/>
  <fieldset className="funding-payment" disabled={busy}><legend>Pay with</legend>
   <label><input type="radio" name="plot-payment" value="usdc" checked={method==='usdc'} onChange={()=>setChosen('usdc')}/>USDC · Google or email</label>
   <label><input type="radio" name="plot-payment" value="sol" checked={method==='sol'} onChange={()=>setChosen('sol')}/>SOL · Phantom</label>
  </fieldset>
  {method==='usdc'
   ?<ManagedPurchaseActions selected={selected} managed={managed} accountWallet={accountWallet} offered={offers.usdc} checkout={checkout} onLocked={lock('usdc')}/>
   :<PhantomPurchaseActions selected={selected} wallet={accountWallet} prices={offers.sol} onLocked={lock('sol')}/>}
 </Glass></div></section>;
}

export function PlotFundingPanel({wallet}:{wallet:string|null}){
 const managed=useManagedWallet();
 const {config,current,error}=useMarketProvider();
 if (!config||!current) return error?<p role="alert">Purchases are unavailable.</p>:<LoadingState>Loading purchase options…</LoadingState>;
 // Each provider brings its own purchase: with Byte the viewer buys USDC by card; PLOT keeps its point packages.
 if (current.id!==config.id&&current.asset.id===USDC_DEVNET) return <UsdcPurchasePanel asset={current.asset} wallet={wallet} managed={{ready:managed.status==='ready',wallet:managed.address,email:managed.email}} checkout={order=>managed.checkout?.(order)??null}/>;
 if (config.execution!=='solana') return <ProviderPurchasePanel key={JSON.stringify([config.id,config.asset.id,wallet])} config={config} wallet={wallet}/>;
 return <PlotPurchaseExperience asset={config.asset} managed={{ready:managed.status==='ready',wallet:managed.address,email:managed.email,client:managed.client}} checkout={order=>managed.checkout?.(order)??null}/>;
}
