import {Fragment,useEffect,useMemo,useRef,useState} from 'react';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {Search} from 'lucide-react';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {PlotClientController,type PlotControllerSnapshot} from '../plot/client-controller.js';
import {getWallets} from '@wallet-standard/app';
import {mobileBrowser,phantomBrowseUrl} from './lib/phantom-browser.js';
import {useManagedWallet,type ManagedWalletState} from './managed-wallet-provider.js';
import type {ManagedWalletClient} from '../plot/managed-wallet.js';
import {accountFinalized,intentPending,predictionAvailable} from '../plot/plot-action-guards.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {PlotResolutionCard} from './components/plot-resolution-card.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {Button} from './components/button.js';
import {BetSheet} from './components/bet-sheet.js';
import {BusyNote,EmptyState,ErrorState,MarketSkeletons} from './components/list-state.js';
import {groupByGame,plotChannelMatches,plotGameMatches} from '../plot/plot-read-client.js';
import {formatAssetAmount,plotAsset} from '../markets/amount.js';
import {useMarketProvider} from './use-market-provider.js';
import {prefetchingFetch} from './lib/markets-prefetch.js';
import {poll} from './lib/poll.js';
import {track,trackFailure} from './lib/analytics.js';
import {browserStore,sessionToken} from './lib/session.js';


type ManagedSession={ready:boolean;wallet?:string;client:ManagedWalletClient|null;status?:ManagedWalletState['status'];login?:()=>void;logout?:()=>Promise<void>};
/** Leaving the section and coming back keeps the session, the balance and any operation in progress. */
let shared:{wallet:string;controller:PlotClientController}|null=null;
function controllerFor(wallet:string){
 if(shared?.wallet!==wallet)shared={wallet,controller:new PlotClientController({base:location.origin,stateStore:browserStore,randomId:()=>crypto.randomUUID(),fetchImpl:prefetchingFetch})};
 return shared.controller;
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
 return <BusyNote>Connecting your Plot wallet…</BusyNote>;
}

/** The game filter also survives leaving the section. */
let lastGame:{id:string;name:string}|null=null;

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
 const controller=useMemo(()=>controllerFor(wallet),[wallet]);
 const [snapshot,setSnapshot]=useState<PlotControllerSnapshot>(()=>controller.snapshot());
 const [attempt,setAttempt]=useState(0),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false),[query,setQueryState]=useState(initialQuery),[tab,setTab]=useState<'active'|'own'>('active');
 const [game,setGameState]=useState(lastGame);
 const setGame=(value:typeof lastGame)=>{lastGame=value;setGameState(value);};
 const [selection,setSelection]=useState<{marketId:string;optionId:string}|null>(null);
 /** A confirmed bet that is not signed yet. */
 const [placing,setPlacing]=useState<{marketIdentity:string;option:number|null;amount:string}|null>(null);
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
   // A claim left over from an older version needs nothing from the viewer: the server pays it.
   if(result.intent&&result.intent.request.operation!=='claim'&&['failed','expired_absent'].includes(result.intent.stage)){
    track('action_failed',{action:'bet',stage:'confirm',code:result.intent.stage==='failed'?'rejected':'expired'});
    setError('Your last bet was not placed and your balance was not charged. You can try again.');
   }
  };
  const stop=poll(check,()=>checks<15?2000:10000,1000);
  return()=>{active=false;stop();};
 },[controller,snapshot.wallet,pending]);
 useEffect(()=>{onAccount?.(snapshot.account);},[onAccount,snapshot.account]);
 const run=async(work:()=>Promise<unknown>,action?:'bet')=>{
  if(busy)return;
  working.current=true;setBusy(true);setError('');
  try{await work();}
  catch(e){
   await refresh().catch(()=>setSnapshot(controller.snapshot()));
   // Once signed, a lost response is not a failure: the pending state says so and the checks settle it.
   const intent=controller.snapshot().intent;
   if(!intentPending(intent)||!intent.signature){
    if(action)trackFailure(action,intentPending(intent)?'sign':'prepare',e);
    setError(e instanceof Error?e.message:'Could not complete the operation.');
   }
  }finally{working.current=false;setBusy(false);}
 };
 const selected=selection?snapshot.markets.find(m=>m.id===selection.marketId):undefined;
 const marketFact=(marketId:string)=>{const channel=snapshot.markets.find(m=>m.id===marketId)?.broadcasterLogin;return {market_id:marketId,...(channel?{channel}:{})};};
 const placeBet=(amount:string)=>{if(!selection||!selected||busy)return;track('bet_confirm_tapped',{...marketFact(selection.marketId),amount_plot:Number(amount)});
 // The wallet may ask for a code in its own dialog. The sheet is modal and would cover it, so it closes first
 // and the card says what is going on.
 setSelection(null);setPlacing({marketIdentity:selected.marketIdentity,option:selected.options.find(o=>o.id===selection.optionId)?.optionIndex??null,amount});
 void run(async()=>{try{
  await controller.preparePrediction({...selection,amount});
  setSnapshot(await controller.signAndSubmitIntent(signed=>{setSnapshot(signed);setPlacing(null);}));
 }finally{setPlacing(null);}},'bet');};
 const pendingBet=placing??(pending&&snapshot.intent?.request.operation==='place_prediction'?snapshot.intent.request.parameters:null);
 const progress=placing?'Placing':'Confirming';
 const search=query.trim();
 const foundMarkets=snapshot.markets.filter(m=>(m.chainStatus==='open'||m.chainStatus==='locked')&&(!search||plotChannelMatches(m,search)||plotGameMatches(m,search)||(m.title??'').toLowerCase().includes(search.toLowerCase())));
 const games=groupByGame(foundMarkets);
 // The chosen game stays in the list without markets, so the viewer can see why the feed is empty.
 const gameOptions=game&&!games.some(g=>g.id===game.id)?[...games,{...game,markets:[]}]:games;
 const shownGames=game?games.filter(g=>g.id===game.id):games;
 const liveMarkets=shownGames.flatMap(g=>g.markets);
 const segmented=gameOptions.some(g=>g.id!=='other');
 const marketDates=new Map(snapshot.markets.map(m=>[m.id,Date.parse(m.closesAt)||0]));
 const ownPositions=[...(snapshot.account?.positions??[])].sort((a,b)=>(marketDates.get(b.marketId)??0)-(marketDates.get(a.marketId)??0));
 return <>
  <div className="phone-search-wrap"><Glass className="phone-search"><Search size={18}/><input aria-label="Search streamers or games" placeholder="Search streamers or games" value={query} onChange={e=>setQuery(e.target.value)}/></Glass></div>
  <div className="phone-feed-tabs" role="group" aria-label="View bets">
   <span className="phone-feed-indicator" aria-hidden="true" style={{left:tab==='active'?4:'50%',width:'calc(50% - 4px)'}}/>
   <button type="button" aria-pressed={tab==='active'} onClick={()=>setTab('active')}>Active</button>
   <button type="button" aria-pressed={tab==='own'} onClick={()=>setTab('own')}>My bets</button>
  </div>
  {snapshot.wallet&&snapshot.readOnly&&canBet&&!canSign&&<WalletNotice kind={managedSession?'managed':'phantom'} managed={managed}/>}
  {(error||loadError)&&<ErrorState onRetry={()=>{if(!snapshot.wallet)setAttempt(attempt+1);void run(refresh);}}>{error||loadError}</ErrorState>}
  {tab==='active'&&segmented&&<div className="phone-games" role="group" aria-label="Filter by game">
   <button type="button" aria-pressed={!game} onClick={()=>setGame(null)}>All games <small>{foundMarkets.length}</small></button>
   {gameOptions.map(g=><button type="button" key={g.id} aria-pressed={game?.id===g.id} onClick={()=>setGame({id:g.id,name:g.name})}>{g.name} <small>{g.markets.length}</small></button>)}
  </div>}
  {tab==='active'?<div className="phone-feed">
   {(pending||placing)&&!liveMarkets.some(m=>m.marketIdentity===pendingBet?.marketIdentity)&&<BusyNote>{placing?'Placing your bet…':'Confirming your last transaction…'}</BusyNote>}
   {shownGames.map(g=><Fragment key={g.id}>{segmented&&!game&&<h2 className="phone-game-title">{g.name}</h2>}{g.markets.map(m=>{
    const position=snapshot.account?.positions.find(p=>p.marketId===m.id);
    return <PlotMarketCard key={m.id} market={m} asset={asset} enabled={canBet&&!snapshot.readOnly&&!busy&&!pending&&predictionAvailable(snapshot.account,m)} chosenOutcome={position?.optionId} chosenStake={position?.stake} onChoose={optionId=>{setSelection({marketId:m.id,optionId});track('bet_sheet_opened',marketFact(m.id));controller.warmPrediction(m.id);}}>
     {pendingBet?.marketIdentity===m.marketIdentity&&<BusyNote>{progress} your bet: {format(pendingBet.amount??'0')} {asset.symbol} on {m.options.find(o=>o.optionIndex===pendingBet.option)?.label??'your option'}…</BusyNote>}
    </PlotMarketCard>;
   })}</Fragment>)}
   {!snapshot.marketsLoaded&&!loadError&&<MarketSkeletons/>}
   {snapshot.marketsLoaded&&!liveMarkets.length&&!error&&!loadError&&(search||game?<EmptyState action={<Button type="button" variant="secondary" onClick={()=>{setQuery('');setGame(null);}}>See all markets</Button>}>No open markets{search?` for “${search}”`:''}{game?` in ${game.name}`:''}.</EmptyState>:<EmptyState>No markets available.</EmptyState>)}
  </div>:<div className="phone-bets">
   {ownPositions.map(position=>{
    const market=snapshot.markets.find(m=>m.id===position.marketId);
    return market&&<PlotResolutionCard key={position.marketId} market={market} asset={asset} network={config?.network} account={snapshot.account} position={position}/>;
   })}
   {!snapshot.account?.positions.length&&(snapshot.account||loadError?<EmptyState>{snapshot.account?'No bets yet.':'We could not load your bets.'}</EmptyState>:<MarketSkeletons>Loading your bets…</MarketSkeletons>)}
  </div>}
  {selection&&selected&&<BetSheet key={`${selection.marketId}:${selection.optionId}`} market={selected} optionId={selection.optionId} asset={asset} balance={accountFinalized(snapshot.account)?BigInt(snapshot.account.balance):null} stake={BigInt(snapshot.account?.positions.find(p=>p.marketId===selection.marketId&&p.optionId===selection.optionId)?.stake??'0')} busy={busy} blocked={pending} onClose={()=>setSelection(null)} onConfirm={placeBet}/>}
 </>;
}
export function PlotMarketPanel({wallet,canBet,onAccount,initialQuery,onQuery}:{wallet:string;canBet:boolean;onAccount?:(account:PlotAccount|null)=>void;initialQuery?:string;onQuery?:(query:string)=>void}){
 const managed=useManagedWallet();
 return <PlotMarketExperience key={wallet} wallet={wallet} canBet={canBet} onAccount={onAccount} initialQuery={initialQuery} onQuery={onQuery} managed={{ready:managed.status==='ready',wallet:managed.address,client:managed.client,status:managed.status,login:managed.login,logout:managed.logout}}/>;
}
