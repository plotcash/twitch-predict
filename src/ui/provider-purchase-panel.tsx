import {useEffect,useRef,useState} from 'react';
import type {Execution,ProviderConfig,PurchaseCatalog,PurchaseOffer} from '../markets/provider.js';
import {formatAssetAmount} from '../markets/amount.js';
import {plotTransport} from '../plot/plot-account-client.js';
import {Button} from './components/button.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';

type Purchase = {key:string;offer:string;method:string;result?:Execution};

function readPurchase(key:string):Purchase|null {
 try {return JSON.parse(localStorage.getItem(key) ?? 'null');} catch {return null;}
}

export function ProviderPurchasePanel({config,wallet}:{config:ProviderConfig;wallet:string|null}) {
 const storageKey = `market.purchase.v1.${JSON.stringify([config.id,config.asset.id,wallet])}`;
 const [purchase,setPurchase] = useState(() => readPurchase(storageKey));
 const [offers,setOffers] = useState<PurchaseOffer[]>([]);
 const [selected,setSelected] = useState('');
 const [method,setMethod] = useState('');
 const [error,setError] = useState('');
 const [loaded,setLoaded] = useState(false);
 const [busy,setBusy] = useState(false);
 const inFlight = useRef(false);
 useEffect(() => {
  const abort = new AbortController();
  void fetch('/api/plot/v1/packages',{signal:abort.signal}).then(async response => {
   if (!response.ok) throw new Error();
   const catalog = await response.json() as PurchaseCatalog;
   if (!Array.isArray(catalog.offers)) throw new Error();
   setOffers(catalog.offers);
   setLoaded(true);
  }).catch(() => {if (!abort.signal.aborted) setError('Could not load packages.');});
  return () => abort.abort();
 }, []);

 const offer = offers.find(item => item.id === selected);
 const pending = purchase && !['confirmed','failed'].includes(purchase.result?.status ?? '');
 const choose = (id:string) => {
  setSelected(id);
  setMethod(offers.find(item => item.id === id)?.methods[0]?.id ?? '');
 };
 const save = (value:Purchase) => {
  localStorage.setItem(storageKey,JSON.stringify(value));
  setPurchase(value);
 };
 const run = async () => {
  if (!wallet || inFlight.current) return;
  inFlight.current = true;
  setBusy(true);
  setError('');
  try {
   const transport = plotTransport(location.origin,async () => localStorage.getItem('pointsToken') ?? '');
   const next = pending ? purchase : {key:crypto.randomUUID(),offer:selected,method};
   save(next);
   const id = next.result?.id;
   const raw = id
    ? await transport.request(`/api/plot/v1/purchases/${encodeURIComponent(id)}`,{method:'GET'})
    : await transport.request('/api/plot/v1/purchases',{
     method:'POST',headers:{'Idempotency-Key':next.key},body:JSON.stringify({offer:next.offer,method:next.method}),
    });
   const result = raw as Execution;
   if (!result || !result.id || (id && result.id !== id) ||
       !['server','handoff'].includes(result.mode) ||
       !['prepared','pending','confirmed','failed'].includes(result.status)) throw new Error();
   if (result.url) {
    const url = new URL(result.url);
    if (result.mode !== 'handoff' || url.protocol !== 'https:' || url.username || url.password ||
        !config.handoffOrigins?.includes(url.origin)) throw new Error();
   }
   save({...next,result});
   if (result.status === 'confirmed') window.dispatchEvent(new Event('market-account-changed'));
  } catch {
   setError('Could not verify the purchase. Check the same purchase before starting another.');
  } finally {
   setBusy(false);
   inFlight.current = false;
  }
 };
 const checkout = pending && purchase.result?.mode === 'handoff' ? purchase.result.url : undefined;
 return <section className="phone-funding funding-page" aria-label={`Buy ${config.asset.symbol}`}>
  <div className="funding-layout"><Glass className="funding-panel">
   <h2>Buy {config.asset.symbol}</h2>
   {loaded && !offers.length && <p>Purchases are unavailable.</p>}
   {!wallet && <p>Connect your wallet to purchase.</p>}
   {!pending && offers.length > 0 && <>
    <fieldset className="funding-packages" disabled={!wallet || busy}>
     <legend>Choose a package</legend>
     <div className="funding-package-grid">
      {offers.map(item => <label key={item.id} className="funding-package" data-selected={selected===item.id}>
       <input type="radio" name="provider-package" checked={selected===item.id} onChange={()=>choose(item.id)}/>
       <strong>{formatAssetAmount(item.amount,config.asset)} {config.asset.symbol}</strong>
      </label>)}
     </div>
    </fieldset>
    {offer && <fieldset className="funding-payment" disabled={busy}>
     <legend>Pay with</legend>
     {offer.methods.map(item => <label key={item.id}>
      <input type="radio" name="provider-method" checked={method===item.id} onChange={()=>setMethod(item.id)}/>
      {item.label} · {item.price}
     </label>)}
    </fieldset>}
    <Button disabled={!wallet || !offer || !method || busy} onClick={()=>void run()}>Start purchase</Button>
   </>}
   {checkout && <a className="phone-connect" href={checkout}>Continue to payment</a>}
   {pending && <Button disabled={busy} onClick={()=>void run()}>Check purchase</Button>}
   {purchase?.result?.status === 'confirmed' && <p role="status">Purchase confirmed.</p>}
   {purchase?.result?.status === 'failed' && <p role="status">The purchase failed.</p>}
   {error && <p role="alert">{error}</p>}
  </Glass></div>
 </section>;
}
