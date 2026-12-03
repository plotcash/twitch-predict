import {useEffect,useMemo,useRef,useState} from 'react';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {Search} from 'lucide-react';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {PlotClientController,type PlotControllerSnapshot} from '../plot/client-controller.js';
import {useManagedWallet} from './managed-wallet-provider.js';
import type {ManagedWalletClient} from '../plot/managed-wallet.js';
import {accountFinalized,claimAvailable,intentPending,predictionAvailable} from '../plot/plot-action-guards.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {PlotResolutionCard} from './components/plot-resolution-card.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {Button} from './components/button.js';
import {plotEstimate} from '../plot/plot-estimate.js';
import {plotChannelMatches} from '../plot/plot-read-client.js';
import {decimalAmount,formatAssetAmount,parseAssetAmount,plotAsset} from '../markets/amount.js';
import {useMarketProvider} from './use-market-provider.js';
import {prefetchingFetch} from './lib/markets-prefetch.js';

const store={getItem:async(k:string)=>localStorage.getItem(k),setItem:async(k:string,v:string)=>localStorage.setItem(k,v),deleteItem:async(k:string)=>localStorage.removeItem(k)};
const signingPolicy=()=>{throw new Error('Provider signing configuration unavailable');};

export function PlotMarketExperience({wallet,canBet,managed,onAccount}:{wallet:string;canBet:boolean;managed:{ready:boolean;wallet?:string;client:ManagedWalletClient|null};onAccount?:(account:PlotAccount|null)=>void}){
 const {config}=useMarketProvider();
 const asset=config?.asset??plotAsset;
 const format=(value:string|bigint)=>formatAssetAmount(value,asset);
 const external=!!config&&config.execution!=='solana';
 const {ready,client:managedClient}=managed;
 const managedWallet=managed.wallet;
 const controller=useMemo(()=>new PlotClientController({base:location.origin,sessionStore:store,stateStore:store,signingPolicy,randomId:()=>crypto.randomUUID(),fetchImpl:prefetchingFetch}),[]);
 const [snapshot,setSnapshot]=useState<PlotControllerSnapshot>(()=>controller.snapshot());
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[query,setQuery]=useState(''),[tab,setTab]=useState<'active'|'own'>('active');
 const [selection,setSelection]=useState<{marketId:string;optionId:string}|null>(null),[amount,setAmount]=useState('');
 const connected=useRef(''),working=useRef(false),dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  if(!external)return;
  const token=localStorage.getItem('pointsToken');
  if(!token)return;
  let active=true;
  void controller.loginWithSession({wallet,token,refresh:false}).then(result=>{
   if(active)setSnapshot(result);
  }).catch(()=>{if(active)setError('Could not connect your account.');});
  return()=>{active=false;};
 },[controller,wallet,external]);
 useEffect(()=>{if(selection&&dialog.current&&!dialog.current.open)dialog.current.showModal();},[selection]);
 // Only a signed operation blocks new bets; it is confirmed in the background, never by the user.
 const pending=intentPending(snapshot.intent);
 const refresh=async()=>{const result=await controller.refresh();setSnapshot(result);};
 useEffect(()=>{let active=true;if(external||localStorage.getItem('plotLoginMethod')!=='crossmint'||!ready||!managedClient||!managedWallet||managedWallet!==wallet||connected.current===wallet)return;
  connected.current=wallet;const token=localStorage.getItem('pointsToken');if(!token){connected.current='';return;}
  void controller.loginWithSession({wallet,token,client:managedClient,refresh:false}).then(result=>{
   if(active){setSnapshot(result);setError('');}
  }).catch(e=>{connected.current='';if(active)setError(e instanceof Error?e.message:'Could not load markets.');});
  return()=>{active=false;if(controller.snapshot().wallet!==wallet)connected.current='';};
 },[ready,managedWallet,wallet,controller,managedClient,external]);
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
  if(!snapshot.wallet||pending)return;
  let active=true,timer:ReturnType<typeof setTimeout>;
  const load=async()=>{
   try{const result=await controller.refresh();if(active)setSnapshot(result);}
   catch(e){if(active)setError(e instanceof Error?e.message:'Could not load your market account.');}
   finally{if(active)timer=setTimeout(()=>void load(),10000);}
  };
  // An operation that just ended already left a new account; the first read is only for the first load.
  if(controller.snapshot().account)timer=setTimeout(()=>void load(),10000);else void load();
  return()=>{active=false;clearTimeout(timer);};
 },[controller,snapshot.wallet,pending]);
 // While an operation is pending only its state matters: ask often at first, then at the usual pace.
 useEffect(()=>{
  if(!snapshot.wallet||!pending)return;
  let active=true,checks=0,timer:ReturnType<typeof setTimeout>;
  const check=async()=>{
   // The operation in progress reports its own result.
   if(!working.current){
    checks++;
    const result=await controller.reconcileIntent().catch(()=>controller.snapshot());
    if(!active)return;
    setSnapshot(result);
    if(result.intent&&['failed','expired_absent'].includes(result.intent.stage))setError(result.intent.request.operation==='claim'?'Your last claim did not go through. You can try again.':'Your last bet was not placed and your balance was not charged. You can try again.');
   }
   if(active)timer=setTimeout(()=>void check(),checks<15?2000:10000);
  };
  timer=setTimeout(()=>void check(),1000);
  return()=>{active=false;clearTimeout(timer);};
 },[controller,snapshot.wallet,pending]);
 useEffect(()=>{onAccount?.(snapshot.account);},[onAccount,snapshot.account]);
 const run=async(work:()=>Promise<unknown>)=>{
  if(busy)return;
  working.current=true;setBusy(true);setError('');
  try{await work();}
  catch(e){
   await refresh().catch(()=>setSnapshot(controller.snapshot()));
   // Once signed, a lost response is not a failure: the pending state says so and the checks settle it.
   const intent=controller.snapshot().intent;
   if(!intentPending(intent)||!intent.signature)setError(e instanceof Error?e.message:'Could not complete the operation.');
  }finally{working.current=false;setBusy(false);}
 };
 const connectPhantom=async()=>{if(busy)return;setBusy(true);setError('');try{const found=plotBrowserWallets().find(w=>w.name.toLowerCase().includes('phantom'));if(!found)throw new Error('Open Phantom and switch to Solana Devnet.');const adapter=new PlotBrowserWallet(found);const account=await adapter.connect();if(account.publicKey.toBase58()!==wallet)throw new Error('Connect the same wallet you signed in with.');const next=await controller.login(adapter);localStorage.setItem('plotLoginMethod','phantom');connected.current=wallet;setSnapshot(next);}catch(e){setError(e instanceof Error?e.message:'Could not connect Phantom.');}finally{setBusy(false);}};
 // A Google/email session never falls back to Phantom copy, even while the controller reconnects.
 const managedSession=!!wallet&&localStorage.getItem('plotLoginMethod')==='crossmint';
 const execute=()=>{if(!selection)return;void run(async()=>{try{
  await controller.preparePrediction({marketId:selection.marketId,optionId:selection.optionId,amount:parseAssetAmount(amount,asset.decimals)?.toString()??''});
  // Signed: the bet is on its way, so the sheet closes and the card shows it as pending, not as placed.
  setSnapshot(await controller.signAndSubmitIntent(signed=>{setSnapshot(signed);setSelection(null);setAmount('');}));
 }finally{setSelection(null);}});};
 const claim=(marketId:string)=>void run(async()=>{await controller.prepareClaim({marketId});setSnapshot(await controller.signAndSubmitIntent(setSnapshot));});
 const pendingBet=pending&&snapshot.intent?.request.operation==='place_prediction'?snapshot.intent.request.parameters:null;
 const markets=snapshot.markets.filter(m=>!query||plotChannelMatches(m,query)||(m.title??'').toLowerCase().includes(query.toLowerCase()));
 const liveMarkets=markets.filter(m=>m.chainStatus==='open'||m.chainStatus==='locked');
 return <>
  <div className="phone-search-wrap"><Glass className="phone-search"><Search size={18}/><input aria-label="Search streamers" placeholder="Search streamers" value={query} onChange={e=>setQuery(e.target.value)}/></Glass></div>
  <div className="phone-feed-tabs" role="group" aria-label="View bets"><button type="button" aria-pressed={tab==='active'} onClick={()=>setTab('active')}>Active</button><button type="button" aria-pressed={tab==='own'} onClick={()=>setTab('own')}>My bets</button></div>
  {!snapshot.wallet&&!managedSession&&!external&&<Button type="button" disabled={busy} onClick={()=>void connectPhantom()}>Connect Phantom to bet</Button>}
  {!snapshot.wallet&&!managedSession&&!external&&<p role="status">Connect Phantom to trade, or sign in with Google or email.</p>}
  {!snapshot.wallet&&managedSession&&!error&&<p role="status">Connecting your Plot wallet…</p>}
  {error&&<div className="phone-error" role="alert">{error}<button type="button" onClick={()=>void run(refresh)}>Retry</button></div>}
  {tab==='active'?<div className="phone-feed">{pending&&!liveMarkets.some(m=>m.marketIdentity===pendingBet?.marketIdentity)&&<p className="phone-feedback" role="status">Confirming your last transaction…</p>}{liveMarkets.map(m=><PlotMarketCard key={m.id} market={m} asset={asset} enabled={canBet&&!busy&&!pending&&predictionAvailable(snapshot.account,m)} chosenOutcome={snapshot.account?.positions.find(p=>p.marketId===m.id)?.optionId} chosenStake={snapshot.account?.positions.find(p=>p.marketId===m.id)?.stake} onChoose={optionId=>{setSelection({marketId:m.id,optionId});setAmount('');controller.warmPrediction(m.id);}}>{pendingBet?.marketIdentity===m.marketIdentity&&<p className="phone-feedback" role="status">Confirming your bet: {format(pendingBet.amount??'0')} {asset.symbol} on {m.options.find(o=>o.optionIndex===pendingBet.option)?.label??'your option'}…</p>}</PlotMarketCard>)}{snapshot.wallet&&!liveMarkets.length&&!error&&<p className="phone-empty">No markets available.</p>}</div>:<div className="phone-bets">{snapshot.account?.positions.map(position=>{const market=snapshot.markets.find(m=>m.id===position.marketId);return market?<PlotResolutionCard key={position.marketId} market={market} asset={asset} network={config?.network} account={snapshot.account} position={position} busy={busy} pending={!!pending} onClaim={()=>claim(position.marketId)}/>:null;})}{!snapshot.account?.positions.length&&<p className="phone-empty">No bets yet.</p>}</div>}
  {selection&&(()=>{const market=snapshot.markets.find(m=>m.id===selection.marketId);const optionIndex=market?.options.findIndex(o=>o.id===selection.optionId)??-1;const label=market?.options[optionIndex]?.label??selection.optionId;const balance=accountFinalized(snapshot.account)?BigInt(snapshot.account.balance):null;const value=parseAssetAmount(amount,asset.decimals)??0n;const overBalance=balance!==null&&value>balance;const tone=optionIndex<0?'neutral':optionIndex===0?'positive':'negative';const position=snapshot.account?.positions.find(p=>p.marketId===selection.marketId&&p.optionId===selection.optionId);const existing=position?BigInt(position.stake):0n;const estimate=market&&value>0n&&!overBalance?plotEstimate(market,selection.optionId,value.toString(),existing.toString()):null;const feePct=market&&market.treasuryBps!==null&&market.streamerBps!==null?(market.treasuryBps+market.streamerBps)/100:null;
   return <dialog ref={dialog} aria-label="Confirm bet" className="phone-bet-sheet" data-choice-tone={tone} onCancel={e=>{e.preventDefault();if(!busy)setSelection(null);}}><form onSubmit={e=>{e.preventDefault();execute();}}>
    <div className="phone-sheet-head"><h2>Your bet</h2><button type="button" className="phone-icon-button" aria-label="Close bet" onClick={()=>setSelection(null)}>×</button></div>
    <p>{market?.title?<>{market.title} · </>:null}<strong className="phone-bet-choice">{label}</strong></p>
    <label className="phone-amount-big"><input inputMode={asset.decimals?"decimal":"numeric"} maxLength={50} required placeholder="0" aria-label={`${asset.symbol} to bet`} aria-describedby="phone-amount-hint" value={amount} onChange={e=>setAmount(e.target.value)}/><span>{asset.symbol}</span></label>
    <p id="phone-amount-hint" className="phone-amount-hint">Tap to enter an amount{balance!==null?<> · Balance {format(balance)} {asset.symbol}</>:null}</p>
    <div className="phone-quick phone-quick-4" role="group" aria-label="Quick amounts">{(['10','50','100'] as const).map(v=><button key={v} type="button" aria-pressed={amount===v} disabled={balance!==null&&(parseAssetAmount(v,asset.decimals)??0n)>balance} onClick={()=>setAmount(v)}>{v}</button>)}<button type="button" aria-pressed={balance!==null&&balance>0n&&amount===decimalAmount(balance,asset.decimals)} disabled={!balance} onClick={()=>balance&&setAmount(decimalAmount(balance,asset.decimals))}>Max</button></div>
    {estimate&&<div className="phone-bet-estimate" aria-live="polite">
     <div><span>Your bet</span><b>{format(value.toString())} {asset.symbol}{existing>0n&&<small> · position {format((existing+value).toString())} {asset.symbol}</small>}</b></div>
     <div><span>If {label} wins, you get</span><b className="phone-estimate-win">{format(estimate.payout)} {asset.symbol} <small>({BigInt(estimate.net)>=0n?'+':'−'}{format((BigInt(estimate.net)<0n?-BigInt(estimate.net):BigInt(estimate.net)).toString())} net)</small></b></div>
     <div><span>If {label} loses</span><b className="phone-estimate-loss">−{format((existing+value).toString())} {asset.symbol}</b></div>
     <small>Estimate from the current pool{feePct!==null?`, after ${feePct}% fees`:''}. It changes as others bet.</small>
    </div>}
    {overBalance&&<p role="alert">Exceeds your balance of {format(balance!)} {asset.symbol}.</p>}
    <Button type="submit" className="phone-confirm" tone={tone} disabled={busy||!!pending||!accountFinalized(snapshot.account)||value<1n||overBalance}><span>Confirm bet</span>{value>0n&&!overBalance&&<span>{format(value)} {asset.symbol}</span>}</Button>
   </form></dialog>;})()}
  {snapshot.account?.positions.some(p=>{const m=snapshot.markets.find(x=>x.id===p.marketId);return m&&claimAvailable(snapshot.account,m);})&&tab==='active'&&<p role="status">You have payouts to claim in My bets.</p>}
 </>;
}
export function PlotMarketPanel({wallet,canBet,onAccount}:{wallet:string;canBet:boolean;onAccount?:(account:PlotAccount|null)=>void}){
 const managed=useManagedWallet();
 return <PlotMarketExperience key={wallet} wallet={wallet} canBet={canBet} onAccount={onAccount} managed={{ready:managed.status==='ready',wallet:managed.address,client:managed.client}}/>;
}
