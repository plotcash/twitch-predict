import {useEffect,useState,type ReactNode} from 'react';
import {formatAssetAmount} from '../markets/amount.js';
import type {Asset} from '../markets/provider.js';
import {Button} from './components/button.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {Sheet} from './components/sheet.js';
import {track,trackFailure} from './lib/analytics.js';
import type {OnrampOrder} from './managed-wallet-provider.js';
import {usdcBalance} from './plot-funding-panel.js';

/** Whole USDC the viewer can buy by card. */
export const USDC_AMOUNTS=[5,10,20,50] as const;
const POLL_MS=4000,WAIT_MS=30*60_000;
const units=(usdc:number)=>BigInt(usdc)*1_000_000n;

/** Asks our server for a Crossmint card order of exactly `amount` USDC to the session wallet. */
export async function requestUsdcPurchase(amount:number,receiptEmail:string|undefined,request:typeof fetch=fetch):Promise<OnrampOrder>{
 if(!receiptEmail)throw new Error('We need your account email for the receipt. Sign in again with Google or email.');
 const response=await request('/api/onramp/usdc',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`},body:JSON.stringify({units:units(amount).toString(),receiptEmail})});
 const body=await response.json().catch(()=>({})) as Partial<OnrampOrder>&{error?:string};
 if(!response.ok||typeof body.orderId!=='string'||typeof body.clientSecret!=='string'||typeof body.amountUsd!=='string'||typeof body.amountUsdc!=='string')throw new Error(body.error??'Could not start the card purchase.');
 return {orderId:body.orderId,clientSecret:body.clientSecret,amountUsd:body.amountUsd,amountUsdc:body.amountUsdc};
}

type Managed={ready:boolean;wallet?:string;email?:string};
type Pending={order:OnrampOrder;target:bigint;since:number};

/**
 * Balance tab when the current provider's asset is USDC (Byte): the wallet's USDC and a card purchase
 * through Crossmint. Closing the checkout never cancels a paid order; the USDC lands in the wallet anyway.
 */
export function UsdcPurchasePanel({asset,wallet,managed,checkout}:{asset:Asset;wallet:string|null;managed:Managed;checkout:(order:OnrampOrder)=>ReactNode}){
 const [balance,setBalance]=useState<bigint|null>(null);
 const [selected,setSelected]=useState<typeof USDC_AMOUNTS[number]>(USDC_AMOUNTS[1]);
 const [pending,setPending]=useState<Pending|null>(null),[sheetOpen,setSheetOpen]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const usable=managed.ready&&!!wallet&&managed.wallet===wallet&&!!managed.email;
 // The balance refreshes on its own, faster while a purchase is on its way.
 useEffect(()=>{
  if(!wallet)return;let live=true,timer:ReturnType<typeof setTimeout>|undefined;
  const tick=async()=>{
   const value=await usdcBalance().catch(()=>null);
   if(!live)return;
   if(value!==null)setBalance(value);
   timer=setTimeout(()=>void tick(),pending?POLL_MS:10_000);
  };
  void tick();
  return()=>{live=false;if(timer)clearTimeout(timer);};
 },[wallet,pending]);
 useEffect(()=>{
  if(!pending)return;
  if(balance!==null&&balance>=pending.target){
   setPending(null);setSheetOpen(false);setNotice(`Your ${pending.order.amountUsdc} USDC arrived.`);
   window.dispatchEvent(new Event('market-account-changed'));
  }else if(Date.now()-pending.since>WAIT_MS){
   setPending(null);setSheetOpen(false);setError('Your USDC has not arrived yet. It will show in your balance when it does.');
  }
 },[balance,pending]);
 const buy=async()=>{
  if(!usable||busy||pending)return;
  setBusy(true);setError('');setNotice('');
  track('purchase_started',{package:`usdc-${selected}` as const,method:'card'});
  try{
   const start=balance??await usdcBalance();
   const order=await requestUsdcPurchase(selected,managed.email);
   setPending({order,target:start+units(selected),since:Date.now()});setSheetOpen(true);
   track('card_checkout_opened',{package:`usdc-${selected}` as const});
  }catch(e){trackFailure('purchase','start',e);setError(e instanceof Error?e.message:'Could not start the card purchase.');}
  finally{setBusy(false);}
 };
 return <section className="phone-funding funding-page" aria-label={`Your ${asset.symbol}`}>
  <h2 className="funding-title">Your {asset.symbol}</h2>
  <div className="funding-layout"><Glass className="funding-panel">
   <p className="funding-balance" aria-live="polite">Balance <strong>{balance===null?'—':formatAssetAmount(balance,asset)} {asset.symbol}</strong></p>
   <h2>Buy {asset.symbol}</h2>
   <fieldset className="funding-packages" disabled={busy||!!pending||!usable}>
    <legend>Choose an amount</legend>
    <div className="funding-package-grid">{USDC_AMOUNTS.map(amount=>
     <label key={amount} className="funding-package" data-selected={selected===amount}>
      <input type="radio" name="usdc-amount" value={amount} checked={selected===amount} onChange={()=>setSelected(amount)}/>
      <span><strong>{amount} <small>{asset.symbol}</small></strong></span>
     </label>
    )}</div>
   </fieldset>
   <p className="funding-muted">Crossmint charges your card in USD (fees included) and sends the {asset.symbol} to your Plot wallet on Solana Devnet.</p>
   {!usable&&<p className="funding-muted">Buying {asset.symbol} by card needs a Google or email sign-in.</p>}
   {pending
    ?<><p role="status">Waiting for your {pending.order.amountUsdc} {asset.symbol}…</p><Button type="button" variant="secondary" onClick={()=>setSheetOpen(true)}>Open card payment</Button></>
    :<Button type="button" className="phone-confirm" loading={busy} disabled={!usable||busy} onClick={()=>void buy()}>Buy {selected} {asset.symbol} by card</Button>}
   {notice&&<p role="status">{notice}</p>}
   {error&&<p role="alert">{error}</p>}
  </Glass></div>
  {pending&&sheetOpen&&<Sheet label="Pay by card" title={`Pay ${pending.order.amountUsd} USD by card`} className="onramp-sheet" onClose={()=>setSheetOpen(false)}>
   <p className="funding-muted">Crossmint charges your card (fees included) and sends {pending.order.amountUsdc} {asset.symbol} to your Plot wallet on Solana Devnet.</p>
   <div className="onramp-frame">{checkout(pending.order)}</div>
   <p role="status" className="funding-muted">Waiting for your {asset.symbol}…</p>
  </Sheet>}
 </section>;
}
