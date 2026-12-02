import {useEffect,useMemo,useRef,useState} from 'react';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {Search} from 'lucide-react';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {PlotClientController,type PlotControllerSnapshot} from '../plot/client-controller.js';
import {useManagedWallet} from './managed-wallet-provider.js';
import type {ManagedWalletClient} from '../plot/managed-wallet.js';
import {accountFinalized,claimAvailable,predictionAvailable} from '../plot/plot-action-guards.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {PlotResolutionCard} from './components/plot-resolution-card.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {Button} from './components/button.js';
import {plotEstimate} from '../plot/plot-estimate.js';
import {plotChannelMatches} from '../plot/plot-read-client.js';
import {formatPlot} from '../plot/ui-bridge.js';

const store={getItem:async(k:string)=>localStorage.getItem(k),setItem:async(k:string,v:string)=>localStorage.setItem(k,v),deleteItem:async(k:string)=>localStorage.removeItem(k)};
const signingPolicy=()=>{throw new Error('Provider signing configuration unavailable');};

export function PlotMarketExperience({wallet,canBet,managed,onAccount}:{wallet:string;canBet:boolean;managed:{ready:boolean;wallet?:string;client:ManagedWalletClient|null};onAccount?:(account:PlotAccount|null)=>void}){
 const {ready,client:managedClient}=managed;
 const managedWallet=managed.wallet;
 const controller=useMemo(()=>new PlotClientController({base:location.origin,sessionStore:store,stateStore:store,signingPolicy,randomId:()=>crypto.randomUUID()}),[]);
 const [snapshot,setSnapshot]=useState<PlotControllerSnapshot>(()=>controller.snapshot());
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[query,setQuery]=useState(''),[tab,setTab]=useState<'active'|'own'>('active');
 const [selection,setSelection]=useState<{marketId:string;optionId:string}|null>(null),[amount,setAmount]=useState('');
 const connected=useRef(''),dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{let active=true;void fetch('/api/plot/v1/config').then(r=>r.json()).then(async config=>{if(!active||!['server','handoff'].includes(config.execution))return;const token=localStorage.getItem('pointsToken');if(token)setSnapshot(await controller.loginWithSession({wallet,token,refresh:true}));}).catch(()=>{});return()=>{active=false;};},[controller,wallet]);
 useEffect(()=>{if(selection&&dialog.current&&!dialog.current.open)dialog.current.showModal();},[selection]);
 const refresh=async()=>{const result=await controller.refresh();setSnapshot(result);};
 useEffect(()=>{let active=true;if(localStorage.getItem('plotLoginMethod')!=='crossmint'||!ready||!managedClient||!managedWallet||managedWallet!==wallet||connected.current===wallet)return;
  connected.current=wallet;const token=localStorage.getItem('pointsToken');if(!token){connected.current='';return;}
  void controller.loginWithSession({wallet,token,client:managedClient,refresh:false}).then(result=>{
   if(active){setSnapshot(result);setError('');}
  }).catch(e=>{connected.current='';if(active)setError(e instanceof Error?e.message:'Could not load markets.');});
  return()=>{active=false;if(controller.snapshot().wallet!==wallet)connected.current='';};
 },[ready,managedWallet,wallet,controller,managedClient]);
 useEffect(()=>{
  let active=true,timer:ReturnType<typeof setTimeout>;
  const load=async()=>{
   try{const result=await controller.loadPublic();if(active)setSnapshot(result);}
   catch(e){if(active)setError(e instanceof Error?e.message:'Could not load markets.');}
   finally{if(active)timer=setTimeout(()=>void load(),10000);}
  };
  void load();
  return()=>{active=false;clearTimeout(timer);};
 },[controller]);
 useEffect(()=>{
  if(!snapshot.wallet)return;
  let active=true,timer:ReturnType<typeof setTimeout>;
  const load=async()=>{
   try{const result=await controller.refresh();if(active)setSnapshot(result);}
   catch(e){if(active)setError(e instanceof Error?e.message:'Could not load your PLOT account.');}
   finally{if(active)timer=setTimeout(()=>void load(),10000);}
  };
  void load();
  return()=>{active=false;clearTimeout(timer);};
 },[controller,snapshot.wallet]);
 useEffect(()=>{onAccount?.(snapshot.account);},[onAccount,snapshot.account]);
 const run=async(work:()=>Promise<unknown>)=>{if(busy)return;setBusy(true);setError('');try{await work();await refresh();}catch(e){setError(e instanceof Error?e.message:'Could not complete the operation.');await refresh().catch(()=>{});}finally{setBusy(false);}};
 const connectPhantom=async()=>{if(busy)return;setBusy(true);setError('');try{const found=plotBrowserWallets().find(w=>w.name.toLowerCase().includes('phantom'));if(!found)throw new Error('Open Phantom and switch to Solana Devnet.');const adapter=new PlotBrowserWallet(found);const account=await adapter.connect();if(account.publicKey.toBase58()!==wallet)throw new Error('Connect the same wallet you signed in with.');const next=await controller.login(adapter);localStorage.setItem('plotLoginMethod','phantom');connected.current=wallet;setSnapshot(next);}catch(e){setError(e instanceof Error?e.message:'Could not connect Phantom.');}finally{setBusy(false);}};
 // A Google/email session never falls back to Phantom copy, even while the controller reconnects.
 const managedSession=!!wallet&&localStorage.getItem('plotLoginMethod')==='crossmint';
 const pending=snapshot.intent&&!['confirmed','failed','expired_absent'].includes(snapshot.intent.stage);
 const execute=()=>{if(!selection)return;void run(async()=>{try{await controller.preparePrediction({marketId:selection.marketId,optionId:selection.optionId,amount});await controller.signAndSubmitIntent();await controller.reconcileIntent();setAmount('');}finally{setSelection(null);}});};
 const claim=(marketId:string)=>void run(async()=>{await controller.prepareClaim({marketId});await controller.signAndSubmitIntent();await controller.reconcileIntent();});
 const markets=snapshot.markets.filter(m=>!query||plotChannelMatches(m,query)||(m.title??'').toLowerCase().includes(query.toLowerCase()));
 const liveMarkets=markets.filter(m=>m.chainStatus==='open'||m.chainStatus==='locked');
 return <>
  <div className="phone-search-wrap"><Glass className="phone-search"><Search size={18}/><input aria-label="Search streamers" placeholder="Search streamers" value={query} onChange={e=>setQuery(e.target.value)}/></Glass></div>
  <div className="phone-feed-tabs" role="group" aria-label="View bets"><button type="button" aria-pressed={tab==='active'} onClick={()=>setTab('active')}>Active</button><button type="button" aria-pressed={tab==='own'} onClick={()=>setTab('own')}>My bets</button></div>
  {!snapshot.wallet&&!managedSession&&<Button type="button" disabled={busy} onClick={()=>void connectPhantom()}>Connect Phantom to bet</Button>}
  {!snapshot.wallet&&!managedSession&&<p role="status">Connect Phantom to trade, or sign in with Google or email.</p>}
  {!snapshot.wallet&&managedSession&&!error&&<p role="status">Connecting your Plot wallet…</p>}
  {error&&<div className="phone-error" role="alert">{error}<button type="button" onClick={()=>void run(refresh)}>Retry</button></div>}
  {pending&&snapshot.intent&&<Glass className="phone-position"><p role="status">An operation is awaiting confirmation.</p><Button type="button" disabled={busy} onClick={()=>void run(async()=>{if(snapshot.intent?.stage==='preparing')await controller.resumeIntent();else if(snapshot.intent?.stage==='prepared')await controller.signAndSubmitIntent();else await controller.reconcileIntent();})}>Check transaction</Button></Glass>}
  {tab==='active'?<div className="phone-feed">{liveMarkets.map(m=><PlotMarketCard key={m.id} market={m} enabled={canBet&&!busy&&!pending&&predictionAvailable(snapshot.account,m)} chosenOutcome={snapshot.account?.positions.find(p=>p.marketId===m.id)?.optionId} chosenStake={snapshot.account?.positions.find(p=>p.marketId===m.id)?.stake} onChoose={optionId=>{setSelection({marketId:m.id,optionId});setAmount('');}}/>)}{snapshot.wallet&&!liveMarkets.length&&!error&&<p className="phone-empty">No markets available.</p>}</div>:<div className="phone-bets">{snapshot.account?.positions.map(position=>{const market=snapshot.markets.find(m=>m.id===position.marketId);return market?<PlotResolutionCard key={position.marketId} market={market} account={snapshot.account} position={position} busy={busy} pending={!!pending} onClaim={()=>claim(position.marketId)}/>:null;})}{!snapshot.account?.positions.length&&<p className="phone-empty">No bets yet.</p>}</div>}
  {selection&&(()=>{const market=snapshot.markets.find(m=>m.id===selection.marketId);const optionIndex=market?.options.findIndex(o=>o.id===selection.optionId)??-1;const label=market?.options[optionIndex]?.label??selection.optionId;const balance=accountFinalized(snapshot.account)?BigInt(snapshot.account.balance):null;const value=/^\d+$/.test(amount)?BigInt(amount):0n;const overBalance=balance!==null&&value>balance;const tone=optionIndex<0?'neutral':optionIndex===0?'positive':'negative';const position=snapshot.account?.positions.find(p=>p.marketId===selection.marketId&&p.optionId===selection.optionId);const existing=position?BigInt(position.stake):0n;const estimate=market&&value>0n&&!overBalance?plotEstimate(market,selection.optionId,value.toString(),existing.toString()):null;const feePct=market&&market.treasuryBps!==null&&market.streamerBps!==null?(market.treasuryBps+market.streamerBps)/100:null;
   return <dialog ref={dialog} aria-label="Confirm bet" className="phone-bet-sheet" data-choice-tone={tone} onCancel={e=>{e.preventDefault();if(!busy)setSelection(null);}}><form onSubmit={e=>{e.preventDefault();execute();}}>
    <div className="phone-sheet-head"><h2>Your bet</h2><button type="button" className="phone-icon-button" aria-label="Close bet" onClick={()=>setSelection(null)}>×</button></div>
    <p>{market?.title?<>{market.title} · </>:null}<strong className="phone-bet-choice">{label}</strong></p>
    <label className="phone-amount-big"><input inputMode="numeric" pattern="[0-9]+" required placeholder="0" aria-label="PLOT to bet" aria-describedby="phone-amount-hint" value={amount} onChange={e=>setAmount(e.target.value.replace(/\D/g,''))}/><span>PLOT</span></label>
    <p id="phone-amount-hint" className="phone-amount-hint">Tap to enter an amount{balance!==null?<> · Balance {balance.toString()} PLOT</>:null}</p>
    <div className="phone-quick phone-quick-4" role="group" aria-label="Quick amounts">{(['10','50','100'] as const).map(v=><button key={v} type="button" aria-pressed={amount===v} disabled={balance!==null&&BigInt(v)>balance} onClick={()=>setAmount(v)}>{v}</button>)}<button type="button" aria-pressed={balance!==null&&balance>0n&&amount===balance.toString()} disabled={!balance} onClick={()=>balance&&setAmount(balance.toString())}>Max</button></div>
    {estimate&&<div className="phone-bet-estimate" aria-live="polite">
     <div><span>Your bet</span><b>{formatPlot(value.toString())} PLOT{existing>0n&&<small> · position {formatPlot((existing+value).toString())} PLOT</small>}</b></div>
     <div><span>If {label} wins, you get</span><b className="phone-estimate-win">{formatPlot(estimate.payout)} PLOT <small>({BigInt(estimate.net)>=0n?'+':'−'}{formatPlot((BigInt(estimate.net)<0n?-BigInt(estimate.net):BigInt(estimate.net)).toString())} net)</small></b></div>
     <div><span>If {label} loses</span><b className="phone-estimate-loss">−{formatPlot((existing+value).toString())} PLOT</b></div>
     <small>Estimate from the current pool{feePct!==null?`, after ${feePct}% fees`:''}. It changes as others bet.</small>
    </div>}
    {overBalance&&<p role="alert">Exceeds your balance of {balance!.toString()} PLOT.</p>}
    <Button type="submit" className="phone-confirm" tone={tone} disabled={busy||!!pending||!accountFinalized(snapshot.account)||value<1n||overBalance}><span>Confirm bet</span>{value>0n&&!overBalance&&<span>{value.toString()} PLOT</span>}</Button>
   </form></dialog>;})()}
  {snapshot.account?.positions.some(p=>{const m=snapshot.markets.find(x=>x.id===p.marketId);return m&&claimAvailable(snapshot.account,m);})&&tab==='active'&&<p role="status">You have payouts to claim in My bets.</p>}
 </>;
}
export function PlotMarketPanel({wallet,canBet,onAccount}:{wallet:string;canBet:boolean;onAccount?:(account:PlotAccount|null)=>void}){
 const managed=useManagedWallet();
 return <PlotMarketExperience key={wallet} wallet={wallet} canBet={canBet} onAccount={onAccount} managed={{ready:managed.status==='ready',wallet:managed.address,client:managed.client}}/>;
}
