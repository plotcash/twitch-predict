import {useEffect,useMemo,useState} from 'react';
import {PollarProvider,usePollar} from '@pollar/react';
import {Button} from './components/button.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from '../plot/packages.js';
import {PollarPurchaseClient,type PollarActionClient} from '../plot/pollar-actions.js';
import type {SolPurchase} from '../plot/sol-purchase.js';
import {plotTransport} from '../../mobile/src/lib/plot-account-client.js';
import {number} from './points-ui.js';

const store={getItem:async(k:string)=>localStorage.getItem(k),setItem:async(k:string,v:string)=>localStorage.setItem(k,v),deleteItem:async(k:string)=>localStorage.removeItem(k)};
const token=()=>localStorage.getItem('pointsToken');
export function PlotPurchaseExperience({pollar}:{pollar:{isAuthenticated:boolean;verified:boolean;wallet?:string;client:PollarActionClient;openRamp:(amount:string)=>Promise<void>}}){
 const {isAuthenticated,verified,wallet,client,openRamp}=pollar;
 const [selected,setSelected]=useState<NewPlotPackageId|null>(null),[ready,setReady]=useState(false),[accountWallet,setAccountWallet]=useState(''),[loaded,setLoaded]=useState(false),[order,setOrder]=useState<SolPurchase|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[rampOpened,setRampOpened]=useState(false);
 const purchase=useMemo(()=>wallet?new PollarPurchaseClient(store,plotTransport(location.origin,async()=>token()??''),`${location.origin}|${wallet}`,wallet,client,'USDC','4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'):null,[wallet,client]);
 useEffect(()=>{let live=true;void Promise.all([fetch('/api/plot/v1/packages').then(async r=>r.ok?r.json():null),fetch('/api/points/me',{headers:{Authorization:`Bearer ${token()??''}`}}).then(async r=>r.ok?r.json():null)]).then(([offers,account])=>{if(!live)return;setAccountWallet(account?.wallet??'');setReady(offers?.network==='devnet'&&offers?.usdcEnabled===true&&Object.entries(PLOT_PACKAGES).every(([id,p])=>offers.packages?.some((x:{id:string;plot:string;usdc:string})=>x.id===id&&x.plot===p.plot&&x.usdc===p.usdc)));}).catch(()=>{if(live)setReady(false);});return()=>{live=false;};},[]);
 useEffect(()=>{let live=true;setLoaded(false);if(!purchase)return;void purchase.state().then(value=>{if(live){setOrder(value);setLoaded(true);}}).catch(()=>{if(live)setError('No se pudo recuperar la compra pendiente.');});return()=>{live=false;};},[purchase]);
 const usable=ready&&isAuthenticated&&verified&&!!wallet&&wallet===accountWallet&&!!purchase&&loaded;
 const active=!!order&&!['finalized','expired_absent'].includes(order.stage);
 const execute=async()=>{
  if(!purchase||!selected||busy||!usable||active)return;
  if(!rampOpened){setBusy(true);setError('');try{await openRamp(String(Number(PLOT_PACKAGES[selected].usdc)/1000000));setRampOpened(true);}catch(e){setError(e instanceof Error?e.message:'No se pudo obtener la cotización.');}finally{setBusy(false);}return;}
  setBusy(true);setError('');try{
   await purchase.start(crypto.randomUUID(),selected);const quoted=await purchase.quote();if(quoted.quote?.lamports!==PLOT_PACKAGES[selected].usdc)throw new Error('El precio recibido no coincide con el paquete.');await purchase.pay();await purchase.reconcile();
  }catch(e){setError(e instanceof Error?e.message:'No se pudo completar la compra.');}finally{setOrder(await purchase.state().catch(()=>null));setBusy(false);}
 };
 const reconcile=async()=>{if(!purchase||busy)return;setBusy(true);setError('');try{await purchase.reconcile();}catch(e){setError(e instanceof Error?e.message:'El pago sigue pendiente.');}finally{setOrder(await purchase.state().catch(()=>null));setBusy(false);}};
 const cancel=async()=>{if(!purchase||busy)return;setBusy(true);try{await purchase.abandon();setOrder(null);setError('');}catch(e){setError(e instanceof Error?e.message:'No se pudo cancelar.');}finally{setBusy(false);}};
 return <section className="phone-funding funding-page" aria-label="Tus puntos"><h2 className="funding-title">Tus puntos</h2><div className="funding-layout"><Glass className="funding-panel"><h2>Comprar puntos</h2>
  <fieldset className="funding-packages" disabled={busy||active}><legend>Elegí tus puntos</legend><div className="funding-package-grid">{Object.entries(PLOT_PACKAGES).map(([id,pack])=><label key={id} className="funding-package" data-selected={selected===id}><input type="radio" name="plot-package" value={id} checked={selected===id} onChange={()=>setSelected(id as NewPlotPackageId)}/><span><strong>{number(Number(pack.plot))} <small>PLOT</small></strong><span>{Number(pack.usdc)/1000000} USDC</span></span></label>)}</div></fieldset>
  {!active?<Button type="button" disabled={!usable||!selected||busy} onClick={()=>void execute()}>{busy?'Procesando…':rampOpened?'Comprar puntos':'Continuar con Pollar'}</Button>:order?.signature?<Button type="button" disabled={busy} onClick={()=>void reconcile()}>Revisar compra</Button>:order&&['creating','pending','quoted'].includes(order.stage)?<Button type="button" disabled={busy} onClick={()=>void cancel()}>Cancelar compra sin enviar</Button>:<p role="status">El envío está pendiente de revisión. No vuelvas a pagar hasta comprobarlo en Pollar.</p>}
  {!ready&&<p role="status" className="funding-muted">La compra de PLOT todavía no está disponible.</p>}
  {ready&&!usable&&<p role="status" className="funding-muted">Esperando la sesión de Pollar vinculada a tu cuenta.</p>}
  {order?.stage==='finalized'&&<p role="status">Compra confirmada.</p>}{error&&<p role="alert">{error}</p>}
 </Glass></div></section>;
}
function Purchase(){
 const {isAuthenticated,verified,wallets,getClient,openRampModal}=usePollar();
 return <PlotPurchaseExperience pollar={{isAuthenticated,verified,wallet:wallets.find(w=>w.chain==='SOLANA')?.address,client:getClient() as unknown as PollarActionClient,openRamp:async amount=>{const client=getClient();const {routes}=await client.getRampRoutes('ONRAMP');const route=routes.find(r=>r.asset.chain==='SOLANA'&&r.asset.code==='USDC'&&r.asset.identifier==='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');if(!route)throw new Error('No hay una ruta de compra USDC disponible.');const result=await client.quoteRamp({direction:'ONRAMP',fiat:route.fiat,asset:route.asset,amount:{value:amount,denomination:'out'}});const quote=result.quotes[0];if(!quote)throw new Error('No hay cotización para este paquete.');openRampModal({direction:'buy',country:route.fiat.country,fiat:route.fiat.currency,rail:route.fiat.rail,asset:'USDC',amount:quote.amountIn});}}}/>;
}
export function PlotFundingPanel(){
 const [key,setKey]=useState('');useEffect(()=>{let live=true;void fetch('/api/pollar/config').then(async r=>r.ok?r.json():null).then(x=>{if(live&&typeof x?.publishableKey==='string')setKey(x.publishableKey);}).catch(()=>{});return()=>{live=false;};},[]);
 return key?<PollarProvider client={{apiKey:key}}><Purchase/></PollarProvider>:<section className="phone-funding funding-page"><h2>Tus puntos</h2><p role="status">La compra de PLOT todavía no está disponible.</p></section>;
}
