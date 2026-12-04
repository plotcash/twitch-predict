import {useEffect,useMemo,useRef,useState} from 'react';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {Search} from 'lucide-react';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {PlotClientController,type PlotControllerSnapshot} from '../plot/client-controller.js';
import {getWallets} from '@wallet-standard/app';
import {mobileBrowser,phantomBrowseUrl} from './lib/phantom-browser.js';
import {useManagedWallet,type ManagedWalletState} from './managed-wallet-provider.js';
import type {ManagedWalletClient} from '../plot/managed-wallet.js';
import {AutoClaims} from '../plot/auto-claim.js';
import {accountFinalized,intentPending,predictionAvailable} from '../plot/plot-action-guards.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {PlotResolutionCard} from './components/plot-resolution-card.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {Button} from './components/button.js';
import {BetSheet} from './components/bet-sheet.js';
import {EmptyState,ErrorState,LoadingState} from './components/list-state.js';
import {plotChannelMatches} from '../plot/plot-read-client.js';
import {formatAssetAmount,plotAsset} from '../markets/amount.js';
import {useMarketProvider} from './use-market-provider.js';
import {prefetchingFetch} from './lib/markets-prefetch.js';
import {poll} from './lib/poll.js';
import {browserStore,sessionToken} from './lib/session.js';


type ManagedSession={ready:boolean;wallet?:string;client:ManagedWalletClient|null;status?:ManagedWalletState['status'];login?:()=>void;logout?:()=>Promise<void>};
/** Leaving the section and coming back keeps the session, the balance and any operation in progress. */
let shared:{wallet:string;controller:PlotClientController;claims:AutoClaims}|null=null;
function sessionFor(wallet:string){
 if(shared?.wallet!==wallet)shared={wallet,controller:new PlotClientController({base:location.origin,stateStore:browserStore,randomId:()=>crypto.randomUUID(),fetchImpl:prefetchingFetch}),claims:new AutoClaims()};
 return shared;
}
const findPhantom=()=>plotBrowserWallets().find(w=>w.name.toLowerCase().includes('phantom'))??null;
/** The installed Phantom, including when the extension registers after the page loads. */
function usePhantom(){
 const [found,setFound]=useState(findPhantom);
 useEffect(()=>{const sync=()=>setFound(findPhantom()),wallets=getWallets(),off=[wallets.on('register',sync),wallets.on('unregister',sync)];sync();return()=>off.forEach(stop=>stop());},[]);
 return useMemo(()=>found?new PlotBrowserWallet(found):null,[found]);
}

/** Why a signed-in viewer can see markets but not bet, and the one thing that fixes it. */
function WalletNotice({kind,managed}:{kind:'phantom'|'managed';managed:ManagedSession}){
 if(kind==='phantom')return <div className="phone-wallet-notice"><p role="status">{mobileBrowser()?'To bet with this wallet, open Plot inside Phantom.':'To bet with this wallet, install Phantom and enable Solana Devnet.'}</p>{mobileBrowser()?<a className="phone-connect" href={phantomBrowseUrl(`/app${location.search}#markets`)}>Open in Phantom</a>:<a className="phone-connect" href="https://phantom.com/download" target="_blank" rel="noopener noreferrer">Install Phantom</a>}</div>;
 if(managed.ready)return <div className="phone-wallet-notice"><p role="status">This browser is signed in to a different Plot wallet. Sign in with the Google account or email of this one to bet.</p><Button type="button" variant="secondary" onClick={()=>void managed.logout?.().catch(()=>{}).then(()=>managed.login?.())}>Sign in again</Button></div>;
 if(managed.status==='logged-out')return <div className="phone-wallet-notice"><p role="status">Your wallet session ended. Sign in again to bet.</p><Button type="button" variant="secondary" onClick={()=>managed.login?.()}>Sign in again</Button></div>;
 if(managed.status==='error'||managed.status==='disabled')return <div className="phone-wallet-notice"><p role="status">Your Plot wallet did not load, so you cannot bet right now. Your balance and bets are safe.</p><Button type="button" variant="secondary" onClick={()=>location.reload()}>Reload</Button></div>;
 return <p role="status">Connecting your Plot wallet…</p>;
}

export function PlotMarketExperience({wallet,canBet,managed,onAccount,initialQuery='',onQuery}:{wallet:string;canBet:boolean;managed:ManagedSession;onAccount?:(account:PlotAccount|null)=>void;/** Channel the viewer arrived for. */initialQuery?:string;onQuery?:(query:string)=>void}){
 const {config}=useMarketProvider();
 const asset=config?.asset??plotAsset;
 const format=(value:string|bigint)=>formatAssetAmount(value,asset);
 const loginMethod=localStorage.getItem('plotLoginMethod');
 // A Google/email session never falls back to Phantom, and a Phantom one never uses another wallet.
 const managedSession=loginMethod==='crossmint'||loginMethod!=='phantom'&&managed.wallet===wallet;
 const phantom=usePhantom();
 const managedClient=managedSession&&managed.ready&&managed.wallet===wallet?managed.client:null;
 const signer=managedSession?null:phantom;
 const {controller,claims}=useMemo(()=>sessionFor(wallet),[wallet]);
 const [snapshot,setSnapshot]=useState<PlotControllerSnapshot>(()=>controller.snapshot());
 const [attempt,setAttempt]=useState(0),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false),[query,setQueryState]=useState(initialQuery),[tab,setTab]=useState<'active'|'own'>('active');
 const [selection,setSelection]=useState<{marketId:string;optionId:string}|null>(null);
 const working=useRef(false),loaded=useRef(false);
 const setQuery=(value:string)=>{setQueryState(value);onQuery?.(value);};
 // Reads start right away; the same session gains its signer once the wallet is ready.
 const canSign=!!managedClient||!!signer;
 useEffect(()=>{
  const token=sessionToken(),current=controller.snapshot();
  if(!token||current.wallet===wallet&&(!current.readOnly||!canSign))return;
  let active=true;
  void controller.loginWithSession({wallet,token,...(managedClient?{client:managedClient}:signer?{signer}:{})})
   .then(result=>{if(active)setSnapshot(result);}).catch(()=>{if(active)setError('Could not connect your account.');});
  return()=>{active=false;};
 },[controller,wallet,canSign,attempt]);
 // Only a signed operation blocks new bets; it is confirmed in the background, never by the user.
 const pending=intentPending(snapshot.intent);
 const refresh=async()=>{const result=await controller.refresh();setSnapshot(result);setLoadError('');};
 // One loop reads everything the feed shows. Markets are public, so they load before the session opens.
 useEffect(()=>{
  let active=true;
  const load=async()=>{
   try{
    const first=!loaded.current;
    const result=await (controller.snapshot().wallet?controller.refresh(first?5000:0,found=>{if(active)setSnapshot(found);}):controller.loadPublic());
    if(result.wallet)loaded.current=true;
    if(active){setSnapshot(result);setLoadError('');}
   }catch(e){if(active)setLoadError(e instanceof Error?e.message:'Could not load markets.');}
  };
  const stop=poll(load,()=>10000);
  return()=>{active=false;stop();};
 },[controller,snapshot.wallet]);
 // While an operation is pending only its state matters: ask often at first, then at the usual pace.
 useEffect(()=>{
  if(!snapshot.wallet||!pending)return;
  let active=true,checks=0;
  const check=async()=>{
   // The operation in progress reports its own result.
   if(working.current)return;
   checks++;
   const result=await controller.reconcileIntent().catch(()=>controller.snapshot());
   if(!active)return;
   setSnapshot(result);
   // A failed claim is tried again on its own.
   if(result.intent&&result.intent.request.operation!=='claim'&&['failed','expired_absent'].includes(result.intent.stage))setError('Your last bet was not placed and your balance was not charged. You can try again.');
  };
  const stop=poll(check,()=>checks<15?2000:10000,1000);
  return()=>{active=false;stop();};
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
 const selected=selection?snapshot.markets.find(m=>m.id===selection.marketId):undefined;
 const placeBet=(amount:string)=>{if(!selection)return;void run(async()=>{try{
  await controller.preparePrediction({...selection,amount});
  // Signed: the bet is on its way, so the sheet closes and the card shows it as pending, not as placed.
  setSnapshot(await controller.signAndSubmitIntent(signed=>{setSnapshot(signed);setSelection(null);}));
 }finally{setSelection(null);}});};
 // Payouts and refunds are collected on their own, one at a time, and never while the viewer is placing a bet.
 const collectNext=()=>{
  if(!snapshot.wallet||snapshot.readOnly||working.current||pending||selection||document.hidden)return;
  const marketId=claims.next(snapshot.account,snapshot.markets);
  if(!marketId)return;
  working.current=true;setBusy(true);
  void claims.collect(marketId,{
   prepare:()=>controller.prepareClaim({marketId}),
   sign:()=>controller.signAndSubmitIntent(setSnapshot),
   sent:()=>intentPending(controller.snapshot().intent),
  }).finally(()=>{working.current=false;setBusy(false);setSnapshot(controller.snapshot());});
 };
 // Each feed refresh is a new snapshot, so a payout that could not be collected is tried again from here.
 useEffect(collectNext,[claims,controller,snapshot,pending,selection,busy]);
 const occupied=busy||claims.active;
 const pendingBet=pending&&snapshot.intent?.request.operation==='place_prediction'?snapshot.intent.request.parameters:null;
 const markets=snapshot.markets.filter(m=>!query||plotChannelMatches(m,query)||(m.title??'').toLowerCase().includes(query.toLowerCase()));
 const liveMarkets=markets.filter(m=>m.chainStatus==='open'||m.chainStatus==='locked');
 const marketDates=new Map(snapshot.markets.map(m=>[m.id,Date.parse(m.closesAt)||0]));
 const ownPositions=[...(snapshot.account?.positions??[])].sort((a,b)=>(marketDates.get(b.marketId)??0)-(marketDates.get(a.marketId)??0));
 return <>
  <div className="phone-search-wrap"><Glass className="phone-search"><Search size={18}/><input aria-label="Search streamers" placeholder="Search streamers" value={query} onChange={e=>setQuery(e.target.value)}/></Glass></div>
  <div className="phone-feed-tabs" role="group" aria-label="View bets">
   <span className="phone-feed-indicator" aria-hidden="true" style={{left:tab==='active'?4:'50%',width:'calc(50% - 4px)'}}/>
   <button type="button" aria-pressed={tab==='active'} onClick={()=>setTab('active')}>Active</button>
   <button type="button" aria-pressed={tab==='own'} onClick={()=>setTab('own')}>My bets</button>
  </div>
  {snapshot.wallet&&snapshot.readOnly&&canBet&&!canSign&&<WalletNotice kind={managedSession?'managed':'phantom'} managed={managed}/>}
  {(error||loadError)&&<ErrorState onRetry={()=>{if(!snapshot.wallet)setAttempt(attempt+1);void run(refresh);}}>{error||loadError}</ErrorState>}
  {!snapshot.readOnly&&claims.declined(snapshot.account,snapshot.markets)&&<ErrorState onRetry={()=>{claims.retryDeclined();collectNext();}}>Your wallet did not approve collecting your payout. It is still yours.</ErrorState>}
  {tab==='active'?<div className="phone-feed">
   {claims.active&&!pending&&<p className="phone-feedback" role="status">Collecting your payout…</p>}
   {pending&&!liveMarkets.some(m=>m.marketIdentity===pendingBet?.marketIdentity)&&<p className="phone-feedback" role="status">{snapshot.intent?.request.operation==='claim'?'Collecting your payout…':'Confirming your last transaction…'}</p>}
   {liveMarkets.map(m=>{
    const position=snapshot.account?.positions.find(p=>p.marketId===m.id);
    return <PlotMarketCard key={m.id} market={m} asset={asset} enabled={canBet&&!snapshot.readOnly&&!occupied&&!pending&&predictionAvailable(snapshot.account,m)} chosenOutcome={position?.optionId} chosenStake={position?.stake} onChoose={optionId=>{setSelection({marketId:m.id,optionId});controller.warmPrediction(m.id);}}>
     {pendingBet?.marketIdentity===m.marketIdentity&&<p className="phone-feedback" role="status">Confirming your bet: {format(pendingBet.amount??'0')} {asset.symbol} on {m.options.find(o=>o.optionIndex===pendingBet.option)?.label??'your option'}…</p>}
    </PlotMarketCard>;
   })}
   {snapshot.wallet&&!liveMarkets.length&&!error&&!loadError&&(query?<EmptyState action={<Button type="button" variant="secondary" onClick={()=>setQuery('')}>See all markets</Button>}>No open markets for “{query}”.</EmptyState>:<EmptyState>No markets available.</EmptyState>)}
  </div>:<div className="phone-bets">
   {ownPositions.map(position=>{
    const market=snapshot.markets.find(m=>m.id===position.marketId);
    return market&&<PlotResolutionCard key={position.marketId} market={market} asset={asset} network={config?.network} account={snapshot.account} position={position} collection={snapshot.readOnly?'waiting':claims.progress(position.marketId)}/>;
   })}
   {!snapshot.account?.positions.length&&(snapshot.account||loadError?<EmptyState>{snapshot.account?'No bets yet.':'We could not load your bets.'}</EmptyState>:<LoadingState>Loading your bets…</LoadingState>)}
  </div>}
  {selection&&selected&&<BetSheet key={`${selection.marketId}:${selection.optionId}`} market={selected} optionId={selection.optionId} asset={asset} balance={accountFinalized(snapshot.account)?BigInt(snapshot.account.balance):null} stake={BigInt(snapshot.account?.positions.find(p=>p.marketId===selection.marketId&&p.optionId===selection.optionId)?.stake??'0')} busy={busy} blocked={pending} onClose={()=>setSelection(null)} onConfirm={placeBet}/>}
 </>;
}
export function PlotMarketPanel({wallet,canBet,onAccount,initialQuery,onQuery}:{wallet:string;canBet:boolean;onAccount?:(account:PlotAccount|null)=>void;initialQuery?:string;onQuery?:(query:string)=>void}){
 const managed=useManagedWallet();
 return <PlotMarketExperience key={wallet} wallet={wallet} canBet={canBet} onAccount={onAccount} initialQuery={initialQuery} onQuery={onQuery} managed={{ready:managed.status==='ready',wallet:managed.address,client:managed.client,status:managed.status,login:managed.login,logout:managed.logout}}/>;
}
