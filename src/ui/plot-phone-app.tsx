import {useEffect,useId,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,Check,Layers3,Loader2,RefreshCw,Search,UserRound,Wallet,X} from 'lucide-react';
import {accountFinalized,claimAvailable,predictionAvailable} from '../../mobile/src/lib/plot-action-guards.js';
import {plotEstimate} from '../../mobile/src/lib/plot-estimate.js';
import type {PlotReadMarket} from '../../mobile/src/lib/plot-read-client.js';
import {formatPlot,formatSol,isDecimalU64,shortWallet,type PlotUiActions,type PlotUiState} from '../plot/ui-bridge.js';
import {plotBrand} from '../brand.js';
import {Button} from './components/button.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {PlotResolutionCard} from './components/plot-resolution-card.js';
import {PollarLoginButton} from './pollar-login-button.js';
import {OutcomeFrame} from './vendor/corsair/outcome-frame.js';
import {LiquidGlass} from './vendor/opaline/liquid-glass.js';
import {useActiveIndicator} from './vendor/opaline/use-active-indicator.js';

export type PlotSection='bets'|'wallet'|'profile';

const normalize=(value:string)=>value.trim().replace(/^@/,'').toLowerCase();

function formatUsdc(units:string):string {
 const value=BigInt(units);
 return `${value/1000000n}.${(value%1000000n).toString().padStart(6,'0')} USDC`;
}

function formatDate(iso:string):string {
 const d=new Date(iso);
 return Number.isNaN(d.getTime())?'Sin datos':new Intl.DateTimeFormat('es-AR',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}).format(d);
}

function SolCheckoutPanel({
 state,
 actions,
 compact=false,
}:{
 state:PlotUiState;
 actions:PlotUiActions;
 compact?:boolean;
}){
 const {purchase,busy,packages}=state;
 const locked=state.readOnly;
 const active=!!purchase&&!['finalized','expired_absent'].includes(purchase.stage);
 const configuredPrices=packages.every(p=>p.lamports!==null);
 return <Glass className="funding-panel" style={{padding:16,borderRadius:'var(--panel-radius)',marginBottom:compact?16:0}}>
  <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',gap:12,flexWrap:'wrap',marginBottom:12}}>
   <h2 style={{fontSize:compact?19:20,margin:0}}>Comprar PLOT · {state.usdcEnabled?'SOL o USDC':'SOL'} Devnet</h2>
   <small style={{fontSize:12,opacity:.8}}>{configuredPrices?'Precio configurable · Devnet':'Pago finalizado · Sin simulación'}</small>
  </div>
  {locked&&<p role="status" style={{fontSize:12,opacity:.85,margin:'0 0 10px'}}>Sesión de Pollar: comprar PLOT llega en el próximo paso. Mientras tanto podés consultar saldo y mercados.</p>}
  {!active?(
   <div className="funding-package-grid" style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:10}}>
    {(packages.flatMap(packageOffer=>[
      {id:packageOffer.id,currency:'SOL' as const,label:`${packageOffer.plot} PLOT · SOL`,variant:'default' as const},
      ...(state.usdcEnabled&&packageOffer.usdc?[{id:packageOffer.id,currency:'USDC' as const,label:`${packageOffer.plot} PLOT · USDC`,variant:'secondary' as const}]:[]),
    ])).map(option=>(
     <Button
      key={`${option.id}-${option.currency}`}
      type="button"
      variant={option.variant}
      disabled={busy||!state.wallet||locked}
      style={{width:'100%',height:'auto',minHeight:48,padding:'10px 12px',whiteSpace:'normal'}}
      onClick={()=>{void actions.startPurchase(option.id,option.currency);}}
     >
      {option.label}
     </Button>
    ))}
   </div>
  ):(
   <div className="funding-quote" style={{marginTop:4,paddingTop:12,borderTop:'1px solid rgb(255 255 255 / .1)',display:'grid',gap:10}}>
    {purchase.stage!=='quoted'&&(
     <p role="status" style={{fontSize:13}}>
      {purchase.stage==='creating'?'Creando orden de compra en el servidor…':
       purchase.stage==='pending'?'Orden creada; falta preparar la transferencia vinculada.':
       purchase.stage==='signed'?purchase.broadcastOutcome==='preflight_rejected'?'La simulación previa rechazó el envío; no se transmitió un segundo pago.':'Firma guardada localmente; podés reenviar los mismos bytes o revisar el crédito.':
       'Pago enviado a Solana Devnet; esperando confirmación finalizada y acreditación idempotente.'}
     </p>
    )}
    <div style={{display:'flex',flexWrap:'wrap',gap:10}}>
     {purchase.stage==='creating'&&<Button type="button" disabled={busy} onClick={()=>{void actions.resumePurchase();}}>Recuperar orden</Button>}
     {purchase.stage==='pending'&&<Button type="button" disabled={busy} onClick={()=>{void actions.quotePurchase();}}>Preparar cotización</Button>}
     {purchase.stage==='quoted'&&purchase.quote&&<Button type="button" disabled={busy} onClick={()=>{void actions.payPurchase();}}>Firmar y enviar pago</Button>}
     {purchase.stage==='signed'&&<Button type="button" disabled={busy} onClick={()=>{void actions.retryPurchaseBroadcast();}}>Reintentar envío firmado</Button>}
     {['signed','submitted'].includes(purchase.stage)&&<Button type="button" variant={purchase.stage==='submitted'?'default':'secondary'} disabled={busy} onClick={()=>{void actions.reconcilePurchase();}}>Revisar pago y crédito</Button>}
     {purchase.stage==='signed'&&purchase.broadcastOutcome==='preflight_rejected'&&<><Button type="button" disabled={busy} onClick={()=>{void actions.quotePurchase();}}>Preparar cotización</Button><Button type="button" variant="secondary" disabled={busy} onClick={()=>{void actions.expirePurchaseAbsent();}}>Comprobar vencimiento</Button></>}
     {['creating','pending','quoted'].includes(purchase.stage)&&<Button type="button" variant="secondary" disabled={busy} onClick={()=>{void actions.abandonPurchase();}}>Cancelar orden sin firmar</Button>}
    </div>
    {purchase.stage==='quoted'&&purchase.quote&&(
     <>
      <dl className="phone-receipt" style={{margin:0}}>
       <div><dt>Paquete</dt><dd>{purchase.package==='small'?'600':'400'} PLOT</dd></div>
       <div><dt>Pago</dt><dd>{purchase.currency==='USDC'?formatUsdc(purchase.quote.lamports):`${formatSol(purchase.quote.lamports)} de Devnet (${purchase.quote.lamports} lamports)`}</dd></div>
       <div><dt>Destino</dt><dd title={purchase.quote.recipient}>{shortWallet(purchase.quote.recipient)}</dd></div>
       <div><dt>Vence</dt><dd>{formatDate(purchase.quote.expiresAt)}</dd></div>
      </dl>
      <p style={{fontSize:12,opacity:.82,overflowWrap:'anywhere'}}>Destino completo: {purchase.quote.recipient}</p>
     </>
    )}
   </div>
  )}
 </Glass>;
}

function PredictionComposer({
 market,
 selectedOptionId,
 state,
 amount,
 setAmount,
 onSubmit,
}:{
 market:PlotReadMarket;
 selectedOptionId?:string;
 state:PlotUiState;
 amount:string;
 setAmount:(next:string)=>void;
 onSubmit:()=>void;
}){
 const position=state.account?.positions.find(p=>p.marketId===market.id);
 const pending=!!state.intent&&!['confirmed','failed','expired_absent'].includes(state.intent.stage);
 const open=predictionAvailable(state.account,market);
 if(!state.wallet||!open||state.readOnly)return null;
 const lockedOption=position?position.optionId:undefined;
 const effectiveOption=lockedOption??selectedOptionId;
 const optionLabel=market.options.find(o=>o.id===effectiveOption)?.label??effectiveOption;
 const estimate=effectiveOption?plotEstimate(market,effectiveOption,amount,position?.optionId===effectiveOption?position.stake:'0'):null;
 const account=state.account;
 const balance=accountFinalized(account)?BigInt(account.balance):0n;
 const validAmount=isDecimalU64(amount,false)&&BigInt(amount)<=balance;
 const inputId=`plot-amount-${market.id.replace(/[^a-zA-Z0-9_-]/g,'-')}`;
 const presets=['400','600',...(balance>0n&&balance!==400n&&balance!==600n?[balance.toString()]:[])].slice(0,3);
 return <div className="phone-position-receipt" style={{marginTop:14,borderRadius:18,border:'1px solid rgb(255 255 255 / .1)',padding:16,display:'grid',gap:12}}>
  <label htmlFor={inputId} className="phone-amount-label">
   Monto PLOT{optionLabel?` · ${optionLabel}`:''}
   <div>
    <input
     id={inputId}
     aria-label="Monto PLOT"
     inputMode="numeric"
     value={amount}
     disabled={state.busy||pending}
     onChange={e=>setAmount(e.target.value.replace(/[^\d]/g,''))}
    />
    <span>PLOT</span>
   </div>
  </label>
  <div className="phone-quick">
   {presets.map(preset=>(
    <button
     key={preset}
     type="button"
     aria-pressed={amount===preset}
     disabled={state.busy||pending||BigInt(preset)>balance}
     onClick={()=>setAmount(preset)}
    >
     {preset===balance.toString()&&preset!=='400'&&preset!=='600'?`Máx (${formatPlot(preset)})`:preset}
    </button>
   ))}
  </div>
  <div className="points-fees" style={{padding:'4px 0',margin:0}}>
   {estimate?(
    <dl>
     <div><dt>Cobro total estimado</dt><dd>{formatPlot(estimate.payout)} PLOT</dd></div>
     <div><dt>Neto estimado</dt><dd>{BigInt(estimate.net)>0n?'+':BigInt(estimate.net)<0n?'-':''}{formatPlot(estimate.net.replace(/^-/,'') )} PLOT</dd></div>
    </dl>
   ):(
    <p style={{margin:0}}>Elegí una opción y un monto válido para ver el cobro total estimado (comisión 2% streamer · 2% tesorería).</p>
   )}
  </div>
  <Button
   type="button"
   className="phone-confirm"
   disabled={state.busy||pending||!state.signingConfigured||!effectiveOption||!validAmount}
   onClick={onSubmit}
  >
   Preparar predicción<ArrowUpRight size={16}/>
  </Button>
 </div>;
}

function PlotMarketDetailView({
 market,
 state,
 selectedOptionId,
 onSelectOption,
 amount,
 setAmount,
 onBack,
 actions,
}:{
 market:PlotReadMarket;
 state:PlotUiState;
 selectedOptionId?:string;
 onSelectOption:(optionId:string)=>void;
 amount:string;
 setAmount:(next:string)=>void;
 onBack:()=>void;
 actions:PlotUiActions;
}){
 const position=state.account?.positions.find(p=>p.marketId===market.id);
 const pending=!!state.intent&&!['confirmed','failed','expired_absent'].includes(state.intent.stage);
 const ready=market.twitchStatus==='open'&&market.chainStatus==='open';
 const ended=market.chainStatus==='resolved'||market.chainStatus==='canceled';
 const status=market.chainStatus===null?'Confirmando':ready?'Abierta':market.chainStatus==='resolved'?'Resuelta':market.chainStatus==='canceled'?'Cancelada':'Cerrada';
 const stakes=market.options.map(o=>o.stake===null?null:BigInt(o.stake));
 const total=stakes.every(v=>v!==null)?stakes.reduce<bigint>((sum,v)=>sum+v!,0n):null;
 const share=(s:bigint|null)=>total===null||total===0n||s===null?'0':(s*100n/total).toString();
 const title=market.title??'Mercado sin título confirmado';
 const effectiveOption=position?.optionId??selectedOptionId;
 return <section className="market-detail detail-hybrid" aria-label="Detalle del mercado" data-layout="hybrid">
  <div className="detail-back-row">
   <button type="button" className="detail-back" onClick={onBack}><ArrowLeft size={18}/>Volver</button>
   <span className="phone-status">{status}</span>
  </div>
  <div className="detail-scroll" tabIndex={0} aria-label="Información del mercado">
   <header className="detail-heading">
    <span className="phone-channel">@{market.broadcasterId}</span>
    <h2>{title}</h2>
   </header>
   <div className="detail-pool-overview">
    <div className="detail-pool-total">
     <span>Pozo total</span>
     <strong>{total===null?'—':new Intl.NumberFormat('es-AR').format(total)} <small>PLOT</small></strong>
     <span>{market.streamerBps!==null&&market.treasuryBps!==null?`Comisión streamer ${market.streamerBps/100}% · tesorería ${market.treasuryBps/100}%`:'Confirmando cadena'}</span>
    </div>
   </div>
   <div className="detail-duel">
    {market.options.map((option,index)=>(
     <OutcomeFrame key={option.id} data-side={index===0?'first':'second'} data-chosen={(position?.optionId??selectedOptionId)===option.id?'true':undefined}>
      <span>{option.label??option.id}</span>
      <strong>{share(stakes[index])}<small>%</small></strong>
      <span>{stakes[index]===null?'Confirmando':`${new Intl.NumberFormat('es-AR').format(stakes[index]!)} PLOT`}</span>
      {position?.optionId===option.id&&<small className="detail-chosen"><Check size={13}/>Tu elección · {formatPlot(position.stake)} PLOT</small>}
     </OutcomeFrame>
    ))}
   </div>
   <div className="phone-pool-split detail-split" role="img" aria-label="Distribución del pozo" data-empty={total===null||total===0n?'true':undefined}>
    {market.options.map((option,index)=>(
     <span key={option.id} className={`phone-pool-share ${index===0?'phone-pool-first':'phone-pool-second'}`} style={{width:total&&total>0n&&stakes[index]!==null?`${(stakes[index]!*100n/total).toString()}%`:'0%'}}/>
    ))}
   </div>
   {!ended&&ready&&state.wallet&&(
    <div className="detail-actions" aria-label="Elegir opción" style={{borderTop:0,paddingTop:4,marginBottom:8}}>
     {market.options.map((option,index)=>(
      <Button
       key={option.id}
       type="button"
       tone={index===0?'positive':'negative'}
       aria-pressed={effectiveOption===option.id}
       disabled={state.readOnly||!predictionAvailable(state.account,market)||state.busy||pending||Boolean(position&&position.optionId!==option.id)}
       onClick={()=>onSelectOption(option.id)}
      >
       <span>{option.label??option.id}</span><ArrowUpRight size={16}/>
      </Button>
     ))}
    </div>
   )}
   <PredictionComposer
    market={market}
    selectedOptionId={effectiveOption}
    state={state}
    amount={amount}
    setAmount={setAmount}
    onSubmit={()=>{if(effectiveOption)void actions.preparePrediction({marketId:market.id,optionId:effectiveOption,amount});}}
   />
   {position&&(
    <div className="detail-own">
     <h3>Tu posición</h3>
     <PlotResolutionCard
      market={market}
      account={state.account}
      position={position}
      busy={state.busy}
      pending={pending}
      onClaim={()=>{void actions.prepareClaim({marketId:market.id});}}
     />
    </div>
   )}
   <details className="detail-more">
    <summary>Fuente y tiempos</summary>
    <dl className="detail-timeline">
     <div><dt>Canal</dt><dd>@{market.broadcasterId}</dd></div>
     <div><dt>Identidad on-chain</dt><dd>{market.marketIdentity.slice(0,10)}…{market.marketIdentity.slice(-8)}</dd></div>
     <div><dt>Cierre de apuestas</dt><dd>{formatDate(market.closesAt)}</dd></div>
     <div><dt>Vencimiento de resolución</dt><dd>{formatDate(market.timeoutAt)}</dd></div>
    </dl>
   </details>
  </div>
 </section>;
}

/** Shared PLOT interface mounted identically in Web and Android Expo DOM. */
export function PlotPhoneApp({
 pollarEnabled=false,
 state,
 actions,
 baseUrl='/',
 initialSection='bets',
 initialMarket='',
 onNavigationStateChange,
 detailControlRef,
}:{
 pollarEnabled?:boolean;
 state:PlotUiState;
 actions:PlotUiActions;
 baseUrl?:string;
 initialSection?:PlotSection;
 initialMarket?:string;
 onNavigationStateChange?:(nav:{section:PlotSection;marketId:string})=>void;
 detailControlRef?:React.MutableRefObject<{handleBack:()=>boolean}|null>;
}){
 const [section,setSection]=useState<PlotSection>(initialSection);
 const [feedTab,setFeedTab]=useState<'active'|'own'>('active');
 const [detailMarketId,setDetailMarketId]=useState(initialMarket);
 const [query,setQuery]=useState('');
 const [selectedChannel,setSelectedChannel]=useState('');
 const [searchOpen,setSearchOpen]=useState(false);
 const [selectedOptions,setSelectedOptions]=useState<Record<string,string>>({});
 const [amounts,setAmounts]=useState<Record<string,string>>({});
 const navRef=useRef<HTMLElement>(null);
 const feedTabsRef=useRef<HTMLDivElement>(null);
 const contentRef=useRef<HTMLDivElement>(null);
 const searchRootRef=useRef<HTMLDivElement>(null);
 const searchInputRef=useRef<HTMLInputElement>(null);
 const searchId=useId();
 const navIndicator=useActiveIndicator(navRef,'[aria-current="page"]');
 const feedIndicator=useActiveIndicator(feedTabsRef);

 useEffect(()=>{
  onNavigationStateChange?.({section,marketId:detailMarketId});
 },[section,detailMarketId,onNavigationStateChange]);

 useEffect(()=>{
  if(!detailControlRef)return;
  detailControlRef.current={
   handleBack:()=>{
    if(detailMarketId){
     setDetailMarketId('');
     return true;
    }
    if(section!=='bets'){
     setSection('bets');
     return true;
    }
    return false;
   },
  };
  return()=>{detailControlRef.current=null;};
 },[detailControlRef,detailMarketId,section]);

 useEffect(()=>{
  const onPointerDown=(event:PointerEvent)=>{
   if(!searchRootRef.current?.contains(event.target as Node))setSearchOpen(false);
  };
  document.addEventListener('pointerdown',onPointerDown);
  return()=>document.removeEventListener('pointerdown',onPointerDown);
 },[]);

 const account=state.account;
 const confirmedBalance=accountFinalized(account)?account.balance:null;
 const pending=!!state.intent&&!['confirmed','failed','expired_absent'].includes(state.intent.stage);
 const q=normalize(query);

 const channels=useMemo(()=>{
  const unique=[...new Set(state.markets.map(m=>m.broadcasterId))];
  return unique.filter(ch=>!q||ch.toLowerCase().includes(q)).slice(0,6);
 },[state.markets,q]);

 const filteredMarkets=useMemo(()=>{
  const list=state.markets.filter(m=>{
   if(selectedChannel)return m.broadcasterId.toLowerCase()===selectedChannel.toLowerCase();
   if(!q)return true;
   return m.broadcasterId.toLowerCase().includes(q)||(m.title??'').toLowerCase().includes(q);
  });
  return [...list].sort((a,b)=>{
   const aOpen=Number(a.twitchStatus==='open'&&a.chainStatus==='open');
   const bOpen=Number(b.twitchStatus==='open'&&b.chainStatus==='open');
   return bOpen-aOpen;
  });
 },[state.markets,selectedChannel,q]);

 const ownEntries=useMemo(()=>{
  const positions=state.account?.positions??[];
  return positions.filter(pos=>{
   const m=state.markets.find(item=>item.id===pos.marketId);
   if(!m)return !q&&!selectedChannel;
   if(selectedChannel)return m.broadcasterId.toLowerCase()===selectedChannel.toLowerCase();
   if(!q)return true;
   return m.broadcasterId.toLowerCase().includes(q)||(m.title??'').toLowerCase().includes(q);
  });
 },[state.account,state.markets,selectedChannel,q]);

 const logoSrc=`${baseUrl.endsWith('/')?baseUrl:`${baseUrl}/`}brand/plot-logo-transparent.png`;
 const detailMarket=detailMarketId?state.markets.find(m=>m.id===detailMarketId):undefined;
 const showSuggestions=searchOpen&&q.length>0&&!selectedChannel&&channels.length>0;

 const goSection=(next:PlotSection)=>{
  setDetailMarketId('');
  setSection(next);
  contentRef.current?.scrollTo({top:0});
 };

 return <div className="phone-app theme-ember" data-signed-in="true" style={{height:'100%',minHeight:'100dvh'}}>
  <LiquidGlass refraction={0} blur={16} tint="var(--nav-surface)" className="phone-nav-shell">
   <div className="phone-top">
    <span className="plot-logo phone-brand" data-size="default">
     <img src={logoSrc} alt={plotBrand.label} width={plotBrand.width} height={plotBrand.height}/>
    </span>
    <div className="phone-balance" hidden={!state.wallet}>
     <small>Saldo PLOT</small>
     <strong>{confirmedBalance!==null?formatPlot(confirmedBalance):'—'}<small>{confirmedBalance!==null?' PLOT':' confirmando'}</small></strong>
    </div>
   </div>
   <nav ref={navRef} className="phone-nav" data-destinations={3} aria-label="Secciones">
    {navIndicator&&<span className="phone-nav-indicator" aria-hidden="true" style={{left:navIndicator.left,width:navIndicator.width}}/>}
    {([
     ['bets','Mis apuestas',Layers3],
     ['wallet','Saldo',Wallet],
     ['profile','Mi perfil',UserRound],
    ] as const).map(([id,label,Icon])=>(
     <button key={id} type="button" aria-current={section===id?'page':undefined} onClick={()=>goSection(id)}>
      <Icon size={16}/>{label}
     </button>
    ))}
   </nav>
  </LiquidGlass>

  <div
   ref={contentRef}
   className={`phone-content ${detailMarket&&section==='bets'?'phone-content-detail':''}`}
   role="main"
   aria-label={section==='wallet'?'Saldo PLOT':section==='profile'?'Mi perfil PLOT':'Mercados PLOT'}
  >
   <h1 className="phone-sr-only">{section==='wallet'?'Saldo PLOT':section==='profile'?'Mi perfil':'Mercados PLOT'}</h1>

   {!state.signingConfigured&&(
    <div className="phone-error" role="status">
     <span>Falta configurar el programa y la mint PLOT de Devnet; las firmas están deshabilitadas.</span>
    </div>
   )}
   {state.error&&(
    <div className="phone-error" role="alert">
     <span>{state.error}</span>
     <button type="button" onClick={()=>{void actions.refresh();}}>Reintentar</button>
    </div>
   )}
   {state.message&&!state.error&&<p className="phone-feedback" role="status">{state.message}</p>}

   {state.wallet&&pending&&state.intent&&(
    <Glass style={{padding:16,borderRadius:20,marginBottom:16,border:'1px solid rgb(255 156 120 / .45)'}}>
     <div style={{display:'grid',gap:10}}>
      <h2 style={{fontSize:20}}>Operación pendiente</h2>
      <p style={{fontSize:13,opacity:.9}}>
       {state.intent.stage==='preparing'
        ?'Recuperando la preparación con el servidor.'
        :state.intent.stage==='prepared'
         ?'Revisá y firmá la operación patrocinada en tu wallet (tu wallet paga 0 SOL de comisión).'
         :'Transacción enviada a Solana Devnet; al revisar se consulta la finalidad o se reenvían los mismos bytes firmados si siguen vigentes.'}
      </p>
      <div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
       {['preparing','prepared'].includes(state.intent.stage)?(
        <Button
         type="button"
         disabled={state.busy||(state.intent.stage==='prepared'&&!state.signingConfigured)}
         onClick={()=>{void (state.intent!.stage==='preparing'?actions.resumeIntent():actions.signAndSubmitIntent());}}
        >
         {state.intent.stage==='preparing'?'Recuperar preparación':'Firmar predicción o cobro'}
        </Button>
       ):(
        <Button type="button" disabled={state.busy} onClick={()=>{void actions.reconcileIntent();}}>
         Revisar operación
        </Button>
       )}
      </div>
     </div>
    </Glass>
   )}

   {detailMarket&&section==='bets'?(
    <PlotMarketDetailView
     market={detailMarket}
     state={state}
     selectedOptionId={selectedOptions[detailMarket.id]}
     onSelectOption={optionId=>setSelectedOptions(prev=>({...prev,[detailMarket.id]:optionId}))}
     amount={amounts[detailMarket.id]??'600'}
     setAmount={val=>setAmounts(prev=>({...prev,[detailMarket.id]:val}))}
     onBack={()=>setDetailMarketId('')}
     actions={actions}
    />
   ):section==='wallet'?(
    <section className="phone-funding funding-page" aria-label="Saldo PLOT">
     <h2 className="funding-title">Saldo PLOT en Devnet</h2>
     <p>Puntos PLOT Token-2022 no transferibles. Se compran exclusivamente con SOL de Devnet y están separados de puntos internos y Byte.</p>
     <section className="funding-summary" aria-label="Resumen de cuenta">
      <div>
       <span>Saldo disponible</span>
       <strong>{state.wallet?(confirmedBalance!==null?formatPlot(confirmedBalance):'Confirmando'):'—'} <small>{state.wallet&&confirmedBalance!==null?'PLOT':''}</small></strong>
       <p>{state.wallet?`Saldo: ${confirmedBalance!==null?`${confirmedBalance} PLOT`:'confirmando'}`:'Conectá tu wallet para consultar tu cuenta.'}</p>
      </div>
      <div className="funding-wallet">
       {state.wallet?(
        <>
         <span>Wallet conectada</span>
         <p title={state.wallet}>{shortWallet(state.wallet)}</p>
         <Button type="button" variant="secondary" size="sm" disabled={state.busy} onClick={()=>{void actions.refresh();}}>
          <RefreshCw size={14}/>Actualizar cuenta y mercados
         </Button>
        </>
       ):(
        <div style={{display:'grid',gap:10}}>
         {pollarEnabled&&<PollarLoginButton busy={state.busy} onSession={session=>actions.loginWithSession(session)}/>}
         <p style={{margin:0,fontSize:12,opacity:.75,textAlign:'center'}}>o con tu wallet de Devnet</p>
         <Button type="button" disabled={state.busy||!state.configured||state.wallets.length===0} onClick={()=>{void actions.login(state.selectedWalletId);}}>
          Iniciar sesión con wallet
         </Button>
        </div>
       )}
      </div>
     </section>
     <div className="funding-layout">
      <SolCheckoutPanel state={state} actions={actions}/>
      <Glass className="funding-panel">
       <h2>Condiciones de operación</h2>
       <p className="funding-muted">Cada compra genera una orden en PostgreSQL y una transferencia de SOL con memo vinculado a la orden. El servidor exige estado <code>finalized</code> en Devnet antes de emitir PLOT de forma idempotente.</p>
       <p className="funding-muted" style={{marginTop:10}}>Para predecir y cobrar, el sponsor cubre renta y comisión de red: tu wallet firma la instrucción sin gastar SOL adicional.</p>
      </Glass>
     </div>
    </section>
   ):section==='profile'?(
    <div className="phone-profile">
     <div className="phone-profile-identity">
      <div className="phone-avatar-large"><UserRound size={28}/></div>
      <strong title={state.wallet??undefined}>{state.wallet?shortWallet(state.wallet):'Sin sesión PLOT'}</strong>
      {state.readOnly&&<span style={{fontSize:12,opacity:.8}}>Sesión Pollar · sólo lectura por ahora</span>}
      <p style={{fontSize:13,textAlign:'center',maxWidth:'36ch',opacity:.85}}>
       Red Solana Devnet · Programa y mint Token-2022 verificados. Separado de puntos internos y de Byte.
      </p>
     </div>
     <div className="phone-profile-stats">
      <Glass><span>Posiciones</span><strong>{state.account?.positions.length??0}</strong></Glass>
      <Glass><span>Saldo</span><strong>{confirmedBalance!==null?`${formatPlot(confirmedBalance)} PLOT`:'—'}</strong></Glass>
      <Glass><span>Red</span><strong>Devnet</strong></Glass>
     </div>
     <section className="phone-connected" aria-label="Sesión de wallet">
      <div className="phone-connected-row" data-connected={state.wallet?'true':'false'}>
       <span className="phone-connected-icon" aria-hidden="true"><Wallet size={18}/></span>
       <span className="phone-connected-label">Wallet Solana</span>
       <small className="phone-connected-status">{state.wallet??(state.wallets.length===0?'No detectada':'Sin conectar')}</small>
       {state.wallet?(
        <button type="button" className="phone-connected-action phone-connected-disconnect" disabled={state.busy} onClick={()=>{void actions.disconnect();}}>
         Desconectar
        </button>
       ):(
        <button type="button" className="phone-connected-action" disabled={state.busy||!state.configured||state.wallets.length===0} onClick={()=>{void actions.login(state.selectedWalletId);}}>
         Conectar
        </button>
       )}
      </div>
     </section>
     {state.wallet&&(
      <div style={{marginTop:18,display:'grid',gap:10}}>
       <Button type="button" variant="secondary" disabled={state.busy} onClick={()=>{void actions.refresh();}}>
        <RefreshCw size={16}/>Actualizar cuenta y mercados
       </Button>
      </div>
     )}
    </div>
   ):(
    <>
     {!state.wallet?(
      <div className="phone-sign-in" style={{marginBottom:16}}>
       <h2>PLOT en Devnet</h2>
       <p>Iniciá sesión con tu wallet de Devnet para comprar PLOT con SOL, predecir sin pagar comisión de red y cobrar tus resultados.</p>
       <div className="phone-sign-in-actions">
        {state.wallets.length>1&&(
         <label style={{display:'grid',gap:6,fontSize:13}}>
          Wallet compatible
          <select
           aria-label="Wallet"
           value={state.selectedWalletId}
           disabled={state.busy}
           onChange={e=>{void actions.selectWallet(e.target.value);}}
           className="plot-input"
           style={{background:'#181614',color:'#f4f0ed',borderColor:'rgb(255 255 255 / .2)'}}
          >
           {state.wallets.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
         </label>
        )}
        {pollarEnabled&&<PollarLoginButton busy={state.busy} onSession={session=>actions.loginWithSession(session)}/>}
        <p style={{margin:0,fontSize:12,opacity:.75}}>o con tu wallet de Devnet</p>
        <Button
         type="button"
         disabled={state.busy||!state.configured||state.wallets.length===0}
         onClick={()=>{void actions.login(state.selectedWalletId);}}
        >
         Iniciar sesión con wallet
        </Button>
        {state.wallets.length===0&&<p role="status" style={{margin:0,fontSize:13}}>No encontramos una wallet compatible con Solana Devnet.</p>}
       </div>
      </div>
     ):(
      <>
       <Glass style={{padding:'12px 16px',borderRadius:18,marginBottom:12}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}>
         <div style={{display:'grid',gap:2,minWidth:0}}>
          <span style={{fontSize:13,fontWeight:600}}>Saldo: {confirmedBalance!==null?`${confirmedBalance} PLOT`:'confirmando'}</span>
          <small style={{fontSize:12,opacity:.8,overflowWrap:'anywhere'}} title={state.wallet}>Wallet: {shortWallet(state.wallet)}</small>
         </div>
         <Button type="button" variant="secondary" size="sm" disabled={state.busy} onClick={()=>{void actions.refresh();}}>
          <RefreshCw size={14}/>Actualizar cuenta y mercados
         </Button>
        </div>
       </Glass>
       <SolCheckoutPanel state={state} actions={actions} compact/>
      </>
     )}

     <div ref={searchRootRef} className="phone-search-wrap">
      <Glass className="phone-search">
       <Search size={18} aria-hidden="true"/>
       <input
        ref={searchInputRef}
        role="combobox"
        aria-label="Buscar streamer"
        aria-expanded={showSuggestions}
        aria-controls={`${searchId}-list`}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="Buscar streamer o mercado"
        value={query}
        onFocus={()=>setSearchOpen(true)}
        onChange={e=>{setQuery(e.target.value);setSelectedChannel('');setSearchOpen(true);}}
        onKeyDown={e=>{if(e.key==='Escape')setSearchOpen(false);}}
       />
       {query&&(
        <button
         type="button"
         className="phone-icon-button"
         aria-label="Limpiar búsqueda"
         onClick={()=>{setQuery('');setSelectedChannel('');setSearchOpen(false);searchInputRef.current?.focus();}}
        >
         <X size={17}/>
        </button>
       )}
      </Glass>
      {showSuggestions&&(
       <div className="phone-search-results">
        <div role="listbox" id={`${searchId}-list`} aria-label="Canales con mercados">
         {channels.map(channel=>(
          <div className="phone-search-row" key={channel}>
           <button
            type="button"
            role="option"
            aria-selected={selectedChannel===channel}
            onClick={()=>{setSelectedChannel(channel);setQuery(`@${channel}`);setSearchOpen(false);}}
           >
            <span className="streamer-avatar">{channel.slice(0,1).toUpperCase()}</span>
            <span><strong>@{channel}</strong><small>{state.markets.filter(m=>m.broadcasterId===channel).length} mercados</small></span>
           </button>
          </div>
         ))}
        </div>
       </div>
      )}
     </div>

     <div ref={feedTabsRef} className="phone-feed-tabs" role="group" aria-label="Ver mercados">
      {feedIndicator&&<span className="phone-feed-indicator" aria-hidden="true" style={{left:feedIndicator.left,width:feedIndicator.width}}/>}
      <button type="button" data-state={feedTab==='active'?'active':undefined} aria-pressed={feedTab==='active'} onClick={()=>setFeedTab('active')}>
       {selectedChannel?`@${selectedChannel}`:'Mercados'}<span>{filteredMarkets.length}</span>
      </button>
      <button type="button" data-state={feedTab==='own'?'active':undefined} aria-pressed={feedTab==='own'} onClick={()=>setFeedTab('own')}>
       Mis jugadas<span>{ownEntries.length}</span>
      </button>
     </div>

     {state.loadingMarkets?(
      <div className="phone-loading" role="status"><Loader2 size={20} className="phone-spin"/>Cargando mercados…</div>
     ):feedTab==='active'?(
      filteredMarkets.length===0?(
       <div className="phone-empty"><Search size={24}/><p>{q?'Sin mercados para esa búsqueda.':'No hay mercados disponibles.'}</p></div>
      ):(
       <div className="phone-feed">
        {filteredMarkets.map(m=>{
         const position=state.account?.positions.find(p=>p.marketId===m.id);
         const open=predictionAvailable(state.account,m);
         const chosen=selectedOptions[m.id];
         return <section key={m.id} style={{display:'grid',gap:10,minWidth:0}}>
          <PlotMarketCard
           market={m}
           selected={chosen}
           chosenOutcome={position?.optionId}
           chosenStake={position?.stake}
           enabled={!!state.wallet&&open&&!state.busy&&!pending}
           onDetail={()=>setDetailMarketId(m.id)}
           onChoose={optionId=>{
            if(position&&position.optionId!==optionId)return;
            setSelectedOptions(prev=>({...prev,[m.id]:optionId}));
           }}
          >
           <PredictionComposer
            market={m}
            selectedOptionId={position?.optionId??chosen}
            state={state}
            amount={amounts[m.id]??'600'}
            setAmount={val=>setAmounts(prev=>({...prev,[m.id]:val}))}
            onSubmit={()=>{
             const target=position?.optionId??chosen;
             if(target)void actions.preparePrediction({marketId:m.id,optionId:target,amount:amounts[m.id]??'600'});
            }}
           />
          </PlotMarketCard>
          {position&&(
           <PlotResolutionCard
            market={m}
            account={state.account}
            position={position}
            busy={state.busy}
            pending={pending}
            onDetail={()=>setDetailMarketId(m.id)}
            onClaim={()=>{void actions.prepareClaim({marketId:m.id});}}
           />
          )}
         </section>;
        })}
       </div>
      )
     ):(
      ownEntries.length===0?(
       <div className="phone-empty"><p>Todavía no tenés jugadas en PLOT.</p></div>
      ):(
       <div className="phone-bets">
        {ownEntries.map(position=>{
         const market=state.markets.find(m=>m.id===position.marketId);
         if(!market){
          return <Glass key={position.marketId} className="phone-position">
           <p>Mercado {position.marketId}</p>
           <p>Apuesta: {formatPlot(position.stake)} PLOT · {claimAvailable(state.account,undefined as unknown as PlotReadMarket)?'':'Sincronizando mercado…'}</p>
          </Glass>;
         }
         return <div key={position.marketId} data-position-key={position.marketId} className="phone-position phone-position-wrap">
          <PlotResolutionCard
           market={market}
           account={state.account}
           position={position}
           busy={state.busy}
           pending={pending}
           onDetail={()=>setDetailMarketId(market.id)}
           onClaim={()=>{void actions.prepareClaim({marketId:market.id});}}
          />
         </div>;
        })}
       </div>
      )
     )}
    </>
   )}
  </div>
 </div>;
}
