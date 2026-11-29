import {useEffect,useMemo,useRef,useState} from 'react';
import {PollarProvider,usePollar} from '@pollar/react';
import {PublicKey} from '@solana/web3.js';
import {Search} from 'lucide-react';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {PlotClientController,type PlotControllerSnapshot} from '../plot/client-controller.js';
import type {PollarActionClient} from '../plot/pollar-actions.js';
import {accountFinalized,claimAvailable,predictionAvailable} from '../../mobile/src/lib/plot-action-guards.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {PlotResolutionCard} from './components/plot-resolution-card.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {Button} from './components/button.js';

const store={getItem:async(k:string)=>localStorage.getItem(k),setItem:async(k:string,v:string)=>localStorage.setItem(k,v),deleteItem:async(k:string)=>localStorage.removeItem(k)};
const signingPolicy=()=>({program:new PublicKey('6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C'),mint:new PublicKey('BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE')});

export function PlotMarketExperience({wallet,canBet,pollar}:{wallet:string;canBet:boolean;pollar:{isAuthenticated:boolean;verified:boolean;wallet?:string;client:PollarActionClient}}){
 const {isAuthenticated,verified,client:pollarClient}=pollar;
 const pollarWallet=pollar.wallet;
 const controller=useMemo(()=>new PlotClientController({base:location.origin,sessionStore:store,stateStore:store,signingPolicy,randomId:()=>crypto.randomUUID()}),[]);
 const [snapshot,setSnapshot]=useState<PlotControllerSnapshot>(()=>controller.snapshot());
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[query,setQuery]=useState(''),[tab,setTab]=useState<'active'|'own'>('active');
 const [selection,setSelection]=useState<{marketId:string;optionId:string}|null>(null),[amount,setAmount]=useState('');
 const connected=useRef(''),dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{if(selection&&dialog.current&&!dialog.current.open)dialog.current.showModal();},[selection]);
 const refresh=async()=>{const result=await controller.refresh();setSnapshot(result);};
 useEffect(()=>{let active=true;if(!isAuthenticated||!verified||!pollarWallet||pollarWallet!==wallet||connected.current===wallet)return;
  connected.current=wallet;const token=localStorage.getItem('pointsToken');if(!token){connected.current='';return;}
  void controller.loginWithSession({wallet,token,client:pollarClient}).then(async()=>{if(active)await refresh();}).catch(e=>{connected.current='';if(active)setError(e instanceof Error?e.message:'No se pudieron consultar los mercados.');});
  return()=>{active=false;};
 },[isAuthenticated,verified,pollarWallet,wallet,controller,pollarClient]);
 useEffect(()=>{if(!snapshot.wallet)return;const timer=setInterval(()=>{void refresh().catch(e=>setError(e instanceof Error?e.message:'No se pudieron consultar los mercados.')); },10000);return()=>clearInterval(timer);},[snapshot.wallet]);
 const run=async(work:()=>Promise<unknown>)=>{if(busy)return;setBusy(true);setError('');try{await work();await refresh();}catch(e){setError(e instanceof Error?e.message:'No se pudo completar la operación.');await refresh().catch(()=>{});}finally{setBusy(false);}};
 const connectPhantom=async()=>{if(busy)return;setBusy(true);setError('');try{const found=plotBrowserWallets().find(w=>w.name.toLowerCase().includes('phantom'));if(!found)throw new Error('Abrí Phantom y activá Solana Devnet.');const adapter=new PlotBrowserWallet(found);const account=await adapter.connect();if(account.publicKey.toBase58()!==wallet)throw new Error('Conectá la misma wallet con la que ingresaste.');const next=await controller.login(adapter);connected.current=wallet;setSnapshot(next);}catch(e){setError(e instanceof Error?e.message:'No se pudo conectar Phantom.');}finally{setBusy(false);}};
 const pending=snapshot.intent&&!['confirmed','failed','expired_absent'].includes(snapshot.intent.stage);
 const execute=()=>{if(!selection)return;void run(async()=>{try{await controller.preparePrediction({marketId:selection.marketId,optionId:selection.optionId,amount});await controller.signAndSubmitIntent();await controller.reconcileIntent();setAmount('');}finally{setSelection(null);}});};
 const claim=(marketId:string)=>void run(async()=>{await controller.prepareClaim({marketId});await controller.signAndSubmitIntent();await controller.reconcileIntent();});
 const markets=snapshot.markets.filter(m=>!query||m.broadcasterId.toLowerCase().includes(query.toLowerCase())||(m.title??'').toLowerCase().includes(query.toLowerCase()));
 const liveMarkets=markets.filter(m=>m.chainStatus==='open'||m.chainStatus==='locked');
 return <>
  <div className="phone-search-wrap"><Glass className="phone-search"><Search size={18}/><input aria-label="Search streamers" placeholder="Search streamers" value={query} onChange={e=>setQuery(e.target.value)}/></Glass></div>
  <div className="phone-feed-tabs" role="group" aria-label="View bets"><button type="button" aria-pressed={tab==='active'} onClick={()=>setTab('active')}>Active</button><button type="button" aria-pressed={tab==='own'} onClick={()=>setTab('own')}>My bets</button></div>
  {!snapshot.wallet&&<Button type="button" disabled={busy} onClick={()=>void connectPhantom()}>Connect Phantom to bet</Button>}
  {!snapshot.wallet&&(isAuthenticated&&verified&&pollarWallet&&pollarWallet!==wallet?<p role="alert">La wallet de Pollar no coincide con la cuenta de Plot.</p>:!isAuthenticated||!verified||!pollarWallet?<p role="status">Conectá Phantom o iniciá sesión con Pollar para operar.</p>:null)}
  {error&&<div className="phone-error" role="alert">{error}<button type="button" onClick={()=>void run(refresh)}>Retry</button></div>}
  {pending&&snapshot.intent&&<Glass className="phone-position"><p role="status">Hay una operación pendiente de confirmación.</p><Button type="button" disabled={busy} onClick={()=>void run(async()=>{if(snapshot.intent?.stage==='preparing')await controller.resumeIntent();else if(snapshot.intent?.stage==='prepared')await controller.signAndSubmitIntent();else await controller.reconcileIntent();})}>Check transaction</Button></Glass>}
  {tab==='active'?<div className="phone-feed">{liveMarkets.map(m=><PlotMarketCard key={m.id} market={m} enabled={canBet&&!busy&&!pending&&predictionAvailable(snapshot.account,m)} chosenOutcome={snapshot.account?.positions.find(p=>p.marketId===m.id)?.optionId} chosenStake={snapshot.account?.positions.find(p=>p.marketId===m.id)?.stake} onChoose={optionId=>{setSelection({marketId:m.id,optionId});setAmount('');}}/>)}{snapshot.wallet&&!liveMarkets.length&&!error&&<p className="phone-empty">No markets available.</p>}</div>:<div className="phone-bets">{snapshot.account?.positions.map(position=>{const market=snapshot.markets.find(m=>m.id===position.marketId);return market?<PlotResolutionCard key={position.marketId} market={market} account={snapshot.account} position={position} busy={busy} pending={!!pending} onClaim={()=>claim(position.marketId)}/>:null;})}{!snapshot.account?.positions.length&&<p className="phone-empty">No bets yet.</p>}</div>}
  {selection&&<dialog ref={dialog} aria-label="Confirm bet" className="phone-bet-sheet" onCancel={e=>{e.preventDefault();if(!busy)setSelection(null);}}><form onSubmit={e=>{e.preventDefault();execute();}}><div className="phone-sheet-head"><h2>Your bet</h2><button type="button" className="phone-icon-button" aria-label="Close bet" onClick={()=>setSelection(null)}>×</button></div><p>{snapshot.markets.find(m=>m.id===selection.marketId)?.options.find(o=>o.id===selection.optionId)?.label??selection.optionId}</p><label className="phone-amount-label">PLOT to bet<input inputMode="numeric" pattern="[0-9]+" required value={amount} onChange={e=>setAmount(e.target.value)}/></label><Button type="submit" disabled={busy||!!pending||!accountFinalized(snapshot.account)||!/^\d+$/.test(amount)||BigInt(amount||'0')<1n}>Confirm bet</Button></form></dialog>}
  {snapshot.account?.positions.some(p=>{const m=snapshot.markets.find(x=>x.id===p.marketId);return m&&claimAvailable(snapshot.account,m);})&&tab==='active'&&<p role="status">Tenés cobros disponibles en My bets.</p>}
 </>;
}
function Markets({wallet,canBet}:{wallet:string;canBet:boolean}){
 const {isAuthenticated,verified,wallets,getClient}=usePollar();
 return <PlotMarketExperience wallet={wallet} canBet={canBet} pollar={{isAuthenticated,verified,wallet:wallets.find(w=>w.chain==='SOLANA')?.address,client:getClient() as unknown as PollarActionClient}}/>;
}
export function PlotMarketPanel({wallet,canBet}:{wallet:string;canBet:boolean}){
 const [key,setKey]=useState('');useEffect(()=>{let live=true;void fetch('/api/pollar/config').then(async r=>r.ok?r.json():null).then(x=>{if(live&&typeof x?.publishableKey==='string')setKey(x.publishableKey);}).catch(()=>{});return()=>{live=false;};},[]);
 return key?<PollarProvider client={{apiKey:key}}><Markets wallet={wallet} canBet={canBet}/></PollarProvider>:<PlotMarketExperience wallet={wallet} canBet={canBet} pollar={{isAuthenticated:false,verified:false,client:{} as PollarActionClient}}/>;
}
