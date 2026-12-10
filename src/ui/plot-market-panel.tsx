import {Fragment,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {Search} from 'lucide-react';
import {PlotBrowserWallet,plotBrowserWallets} from '../plot/browser-wallet.js';
import {PlotClientController,type PlotControllerSnapshot} from '../plot/client-controller.js';
import {getWallets} from '@wallet-standard/app';
import {mobileBrowser,phantomBrowseUrl} from './lib/phantom-browser.js';
import {useManagedWallet,type ManagedWalletState,type OnrampOrder} from './managed-wallet-provider.js';
import type {ManagedWalletClient} from '../plot/managed-wallet.js';
import {accountFinalized,intentPending,marketPastClose} from '../plot/plot-action-guards.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {PlotResolutionCard} from './components/plot-resolution-card.js';
import {LazyTradingContextCard} from './components/trading-details.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {Button} from './components/button.js';
import {BetSheet} from './components/bet-sheet.js';
import {BetTopUpSheet,type BetTopUpStage} from './components/bet-top-up-sheet.js';
import {BusyNote,EmptyState,ErrorState,MarketSkeletons} from './components/list-state.js';
import {IncentiveSheet} from './components/optimistic-incentive.js';
import type {IncentiveQuote,IncentiveRegistration} from '../markets/provider.js';
import {groupByGame,plotChannelMatches,plotGameMatches,type PlotReadMarket} from '../plot/plot-read-client.js';
import {formatAssetAmount,plotAsset} from '../markets/amount.js';
import {useMarketProvider} from './use-market-provider.js';
import {prefetchingFetch} from './lib/markets-prefetch.js';
import {poll} from './lib/poll.js';
import {subscribeMarkets} from './lib/subscribe-markets.js';
import {track,trackFailure} from './lib/analytics.js';
import {apiRequest,browserStore,sessionToken} from './lib/session.js';


type ManagedSession={ready:boolean;wallet?:string;client:ManagedWalletClient|null;status?:ManagedWalletState['status'];login?:()=>void;logout?:()=>Promise<void>;/** Card receipt address; without it there is no top-up. */email?:string;/** The provider's card checkout for an on-ramp order. */checkout?:(order:OnrampOrder)=>ReactNode};
const PREPARE_FAILED='Could not prepare your bet. Nothing was charged.';
const BOUNTY_FAILED='Your bounty was not added. Nothing was charged; you can try again.';
/** How a signed bounty's registration with Byte went, as its card says it. */
function bountyText(registration:IncentiveRegistration,amount:string,label:string){
 return registration==='registered'?`Bounty added: ${amount} on ${label}.`:registration==='rejected'?`Byte did not record this bounty. We're getting your ${amount} back; no action needed.`:'Registering your bounty with Byte…';
}
const CLOSED_DURING_TOP_UP='This market closed before your USDC arrived. The USDC stays in your wallet.';
const TOP_UP_POLL_MS=4000,TOP_UP_WAIT_MS=30*60_000;
/** How long a bet still confirming is followed before its optional bounty is given up. */
const BET_LAND_POLL_MS=1500,BET_LAND_TRIES=20;
/** Asks for the card top-up of a prepared bet. The server computes what is missing and returns one order per bet. */
async function requestBetTopUp(market:PlotReadMarket,intentId:string,receiptEmail:string):Promise<OnrampOrder|'enough_usdc'>{
 const response=await fetch(`/api/plot/v1/markets/${encodeURIComponent(market.broadcasterId)}/${encodeURIComponent(market.predictionId)}/actions/${encodeURIComponent(intentId)}/onramp`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${sessionToken()}`},body:JSON.stringify({receiptEmail}),signal:AbortSignal.timeout(20_000)});
 const body=await response.json().catch(()=>null) as (Partial<OnrampOrder>&{error?:unknown;code?:unknown})|null;
 if(response.status===409&&body?.code==='enough_usdc')return 'enough_usdc';
 if(response.status===409&&body?.error==='Market is closed')throw new Error(CLOSED_DURING_TOP_UP);
 if(!response.ok||typeof body?.orderId!=='string'||typeof body.clientSecret!=='string'||typeof body.amountUsd!=='string'||typeof body.amountUsdc!=='string')throw new Error('Could not start the card top-up.');
 return {orderId:body.orderId,clientSecret:body.clientSecret,amountUsd:body.amountUsd,amountUsdc:body.amountUsdc};
}
/** The session wallet's USDC, in base units, read on chain by our server. */
async function usdcUnits():Promise<bigint>{
 const body=await apiRequest<{units?:unknown}>('/api/managed-wallet/usdc-balance');
 if(typeof body.units!=='string'||!/^[0-9]{1,20}$/.test(body.units))throw new Error('Could not check your USDC balance.');
 return BigInt(body.units);
}
const marketOpen=(market:PlotReadMarket)=>market.chainStatus==='open'&&market.twitchStatus==='open'&&!marketPastClose(market);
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
 const {config,current}=useMarketProvider();
 const asset=config?.asset??plotAsset;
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
 /** A bet waiting for its card top-up. Once the USDC arrives it is prepared and validated again before signing. */
 const [topUp,setTopUp]=useState<{marketId:string;optionId:string;amount:string;order:OnrampOrder;stage:BetTopUpStage;since:number}|null>(null);
 /** The bounty sheet: its market and backable option, and the window Byte quotes for it (null while it loads). */
 const [bounty,setBounty]=useState<{marketId:string;outcomeId:string;quote:IncentiveQuote|null;quoteError:string|null}|null>(null);
 /** A bounty being added, and then how its registration went, shown in its card. */
 const [adding,setAdding]=useState<{marketId:string;amount:string;label:string}|null>(null);
 const [bountyNote,setBountyNote]=useState<{marketId:string;text:string}|null>(null);
 /** The last signed bounty was shown as registering, so how it ends is shown too. Bumping `bountyCheck` follows it again. */
 const followingBounty=useRef(false);
 const [bountyCheck,setBountyCheck]=useState(0);
 const working=useRef(false),loaded=useRef(false),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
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
 // Markets are public, so they load before the session opens; after that the stream (or its polling) keeps them current.
 // With a session, a 10 s loop reads the account and reuses those markets.
 useEffect(()=>{
  let active=true;
  const load=async()=>{
   try{
    const first=!loaded.current;
    const result=await (controller.snapshot().wallet?controller.refresh(first?5000:Infinity,found=>{if(active)setSnapshot(found);}):controller.loadPublic());
    if(result.wallet)loaded.current=true;
    if(active){setSnapshot(result);setLoadError('');}
   }catch(e){if(active)setLoadError(e instanceof Error?e.message:'Could not load markets.');}
  };
  if(!snapshot.wallet){void load();return()=>{active=false;};}
  const stop=poll(load,()=>10000);
  return()=>{active=false;stop();};
 },[controller,snapshot.wallet]);
 useEffect(()=>{
  let active=true;
  const stop=subscribeMarkets(markets=>{
   if(!active)return;
   const result=controller.applyMarkets(markets);
   setSnapshot(result);
   // Without a session the stream is the only reader, so markets arriving clear a failed first load.
   if(!result.wallet)setLoadError('');
  });
  return()=>{active=false;stop();};
 },[controller]);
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
 // A signed bounty still confirming or registering (a reload, a lost answer) is checked on load and then until it settles.
 useEffect(()=>{
  if(!snapshot.wallet||snapshot.readOnly)return;
  let active=true,checks=0,stop=()=>{};
  const check=async()=>{
   // The bounty being added reports its own result.
   if(working.current)return;
   checks++;
   const found=await controller.incentiveStatus().catch(()=>undefined);
   if(!active||found===undefined)return;
   const waiting=!!found&&(found.registration==='prepared'||found.registration==='pending');
   const market=found?.marketId?controller.snapshot().markets.find(m=>m.id===found.marketId):undefined;
   // One that ended before this page followed it was already reported.
   if(found&&(waiting||followingBounty.current)){
    if(found.registration==='failed'){setBountyNote(null);setError(BOUNTY_FAILED);}
    else if(market){
     const marketAsset=market.asset??asset;
     setBountyNote({marketId:market.id,text:bountyText(found.registration,`${formatAssetAmount(found.amount,marketAsset)} ${marketAsset.symbol}`,market.options.find(o=>o.id===found.outcomeId)?.label??'your option')});
    }
   }
   followingBounty.current=waiting;
   if(!waiting)stop();
  };
  stop=poll(check,()=>checks<15?2000:10000);
  return()=>{active=false;stop();};
 },[controller,snapshot.wallet,snapshot.readOnly,bountyCheck]);
 // The header shows the account of the provider new markets use.
 const headerAccount=!current||!config||current.id===config.id?snapshot.account:snapshot.accounts[current.id]??null;
 useEffect(()=>{onAccount?.(headerAccount);},[onAccount,headerAccount]);
 // While the card USDC is on its way: a market that closes ends the wait; a balance that covers the bet offers to confirm.
 useEffect(()=>{
  if(topUp?.stage!=='waiting')return;
  let live=true,timer:ReturnType<typeof setTimeout>|undefined;
  const settle=(stage:BetTopUpStage)=>setTopUp(current=>current?.order.orderId===topUp.order.orderId?{...current,stage}:current);
  const tick=async()=>{
   const market=controller.snapshot().markets.find(m=>m.id===topUp.marketId);
   if(!market||!marketOpen(market)){settle('closed');return;}
   if(Date.now()-topUp.since>TOP_UP_WAIT_MS){settle('timeout');return;}
   const balance=await usdcUnits().catch(()=>null);
   if(!live)return;
   if(balance!==null&&balance>=BigInt(topUp.amount)){settle('arrived');return;}
   timer=setTimeout(()=>void tick(),TOP_UP_POLL_MS);
  };
  timer=setTimeout(()=>void tick(),TOP_UP_POLL_MS);
  return()=>{live=false;if(timer)clearTimeout(timer);};
 },[controller,topUp]);
 const run=async(work:()=>Promise<unknown>,action?:'bet')=>{
  if(busy||working.current)return;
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
 // The bet sheet on the option a market's bounty backs also offers a bounty: Byte's window is asked for when it opens.
 const [betBounty,setBetBounty]=useState<{key:string;quote:IncentiveQuote|null;quoteError:string|null}|null>(null);
 const betKey=selection?`${selection.marketId}:${selection.optionId}`:null;
 const offersBounty=!!selection&&!!selected&&selected.incentives?.backedOutcomeId===selection.optionId&&controller.incentiveAvailable(selected.id);
 useEffect(()=>{
  if(!betKey||!selection||!offersBounty){setBetBounty(null);return;}
  let live=true;const key=betKey;setBetBounty({key,quote:null,quoteError:null});
  void controller.incentiveQuote(selection.marketId,selection.optionId).then(quote=>({quote,quoteError:null}),(e:unknown)=>({quote:null,quoteError:e instanceof Error?e.message:'Byte is unavailable. Nothing was charged.'}))
   .then(found=>{if(live)setBetBounty({key,...found});});
  return()=>{live=false;};
 },[betKey,offersBounty]);
 const marketFact=(marketId:string)=>{const channel=snapshot.markets.find(m=>m.id===marketId)?.broadcasterLogin;return {market_id:marketId,...(channel?{channel}:{})};};
 /** The account of the lane that holds a market's bets: the default one, or its provider's (Byte). */
 const accountOf=(market:PlotReadMarket)=>market.providerId&&market.providerId!==config?.id?snapshot.accounts[market.providerId]??null:snapshot.account;
 const assetOf=(market:PlotReadMarket)=>market.asset??asset;
 /** An instruction that differs from the bet is never signed; the viewer only needs to know nothing was charged. */
 const prepare=(choice:{marketId:string;optionId:string},amount:string)=>controller.preparePrediction({...choice,amount}).catch((e:unknown)=>{throw e instanceof Error&&e.message==='Invalid Byte instruction.'?new Error(PREPARE_FAILED):e;});
 // The wallet may ask for a code in its own dialog. Sheets are modal and would cover it, so they close first
 // and the card says what is going on.
 const submitBet=async(choice:{marketId:string;optionId:string},market:PlotReadMarket,amount:string)=>{
  setPlacing({marketIdentity:market.marketIdentity,option:market.options.find(o=>o.id===choice.optionId)?.optionIndex??null,amount});
  try{
   await prepare(choice,amount);
   setSnapshot(await controller.signAndSubmitIntent(signed=>{setSnapshot(signed);setPlacing(null);}));
  }finally{setPlacing(null);}
 };
 /** With `bountyUnits`, the bounty follows the bet as its own transaction, once the bet went through. */
 const placeBet=(amount:string,bountyUnits?:string)=>{if(!selection||!selected||busy)return;track('bet_confirm_tapped',{...marketFact(selection.marketId),amount_plot:Number(amount)});
 const choice=selection,market=selected;
 setSelection(null);
 void run(async()=>{
  try{await submitBet(choice,market,amount);}
  catch(e){
   // Signed but not confirmed yet (a lost response, or Phantom's broadcast ahead of the chain): followed below.
   const intent=controller.snapshot().intent;
   if(!bountyUnits||!intentPending(intent)||!intent.signature)throw e;
  }
  if(bountyUnits)await bountyAfterBet(market,choice.optionId,BigInt(bountyUnits));
 },'bet');};
 /** The bounty goes only on a bet that landed; one still confirming is followed for a while first. */
 const bountyAfterBet=async(market:PlotReadMarket,outcomeId:string,units:bigint)=>{
  let intent=controller.snapshot().intent;
  for(let tries=0;intentPending(intent);tries++){
   // Leaving the markets screen gives the bounty up: it is never sent where the viewer cannot follow it.
   if(!mounted.current)return;
   if(tries>=BET_LAND_TRIES){setError('Your bet is still confirming, so the bounty was not sent and nothing was charged for it. Add it from the bounty chip once the bet lands.');return;}
   await new Promise(resolve=>setTimeout(resolve,BET_LAND_POLL_MS));
   const next=await controller.reconcileIntent().catch(()=>null);
   if(next)setSnapshot(next);
   intent=controller.snapshot().intent;
  }
  if(!mounted.current)return;
  if(controller.snapshot().intent?.stage!=='confirmed'){setError('Your bet did not go through, so the bounty was not sent. Nothing was charged.');return;}
  // The bet already went through: a bounty that fails says so on its own, never as a failed bet.
  await sendBounty(market,outcomeId,units).catch((e:unknown)=>{setError(`Your bet went through, but the bounty was not added. ${e instanceof Error?e.message:'Nothing was charged.'}`);});
 };
 /** Short on USDC: prepares the bet, asks for the card top-up of that bet, then waits for the USDC. */
 const startTopUp=(amount:string)=>{
  const choice=selection,market=selected,email=managed.email;
  if(!choice||!market||!email||busy)return;
  void run(async()=>{
   let order:OnrampOrder|'enough_usdc';
   try{
    await prepare(choice,amount);
    const intentId=controller.snapshot().intent?.id;
    if(!intentId)throw new Error(PREPARE_FAILED);
    order=await requestBetTopUp(market,intentId,email);
   }finally{setSelection(null);}
   // The wallet already had enough: confirm right away, preparing the bet again.
   if(order==='enough_usdc'){await submitBet(choice,market,amount);return;}
   setTopUp({...choice,amount,order,stage:'waiting',since:Date.now()});
  },'bet');
 };
 const confirmTopUp=()=>{
  const waiting=topUp,market=waiting&&snapshot.markets.find(m=>m.id===waiting.marketId);
  if(!waiting||!market||busy)return;
  setTopUp(null);
  void run(()=>submitBet(waiting,market,waiting.amount),'bet');
 };
 const openBounty=(market:PlotReadMarket,outcomeId:string)=>{
  setBounty({marketId:market.id,outcomeId,quote:null,quoteError:null});setBountyNote(null);
  void controller.incentiveQuote(market.id,outcomeId).then(quote=>({quote,quoteError:null}),(e:unknown)=>({quote:null,quoteError:e instanceof Error?e.message:'Byte is unavailable. Nothing was charged.'}))
   .then(found=>setBounty(current=>current?.marketId===market.id&&current.outcomeId===outcomeId?{...current,...found}:current));
 };
 // Like a bet, the wallet may ask for a code in its own dialog: the sheet closes first and the card says what is going on.
 const sendBounty=async(market:PlotReadMarket,outcomeId:string,units:bigint)=>{
  const label=market.options.find(o=>o.id===outcomeId)?.label??outcomeId,amount=`${formatAssetAmount(units,assetOf(market))} ${assetOf(market).symbol}`;
  setAdding({marketId:market.id,amount,label});
  try{
   const {registration}=await controller.addIncentive({marketId:market.id,outcomeId,amount:units.toString()});
   setSnapshot(controller.snapshot());
   if(registration==='failed')throw new Error(BOUNTY_FAILED);
   setBountyNote({marketId:market.id,text:bountyText(registration,amount,label)});
   // Still registering: followed until Byte records it or it ends.
   if(registration==='prepared'||registration==='pending'){followingBounty.current=true;setBountyCheck(n=>n+1);}
  }finally{setAdding(null);}
 };
 const addBounty=(units:bigint)=>{
  const choice=bounty,market=choice&&snapshot.markets.find(m=>m.id===choice.marketId);
  if(!choice||!market||busy)return;
  setBounty(null);
  void run(()=>sendBounty(market,choice.outcomeId,units));
 };
 const pendingBet=placing??(pending&&snapshot.intent?.request.operation==='place_prediction'?snapshot.intent.request.parameters:null);
 const progress=placing?'Placing':'Confirming';
 const search=query.trim();
 // The card follows the channel the viewer arrived for, and goes away when they search for something else.
 // Only while the server says trading is on: with the flag off the card makes no request at all.
 const tradingOn=(config as {trading?:boolean}|undefined)?.trading===true;
 const channelContext=tradingOn&&initialQuery&&search.toLowerCase()===initialQuery.toLowerCase()?initialQuery.toLowerCase():'';
 const foundMarkets=snapshot.markets.filter(m=>(m.chainStatus==='open'||m.chainStatus==='locked')&&(!search||plotChannelMatches(m,search)||plotGameMatches(m,search)||(m.title??'').toLowerCase().includes(search.toLowerCase())));
 const games=groupByGame(foundMarkets);
 // The chosen game stays in the list without markets, so the viewer can see why the feed is empty.
 const gameOptions=game&&!games.some(g=>g.id===game.id)?[...games,{...game,markets:[]}]:games;
 const shownGames=game?games.filter(g=>g.id===game.id):games;
 const liveMarkets=shownGames.flatMap(g=>g.markets);
 const segmented=gameOptions.some(g=>g.id!=='other');
 const marketDates=new Map(snapshot.markets.map(m=>[m.id,Date.parse(m.closesAt)||0]));
 // Bets of every lane, each with the account it came from, newest market first.
 const ownPositions=Object.entries(snapshot.accounts).flatMap(([lane,account])=>(account?.positions??[]).map(position=>({lane,account,position}))).sort((a,b)=>(marketDates.get(b.position.marketId)??0)-(marketDates.get(a.position.marketId)??0));
 return <>
  <div className="phone-search-wrap"><Glass className="phone-search"><Search size={18}/><input aria-label="Search streamers or games" placeholder="Search streamers or games" value={query} onChange={e=>setQuery(e.target.value)}/></Glass></div>
  {channelContext&&<LazyTradingContextCard login={channelContext}/>}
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
    const position=accountOf(m)?.positions.find(p=>p.marketId===m.id),marketAsset=assetOf(m);
    const enabled=canBet&&!snapshot.readOnly&&!busy&&!pending&&controller.predictionAvailable(m.id);
    return <PlotMarketCard key={m.id} market={m} asset={marketAsset} enabled={enabled} chosenOutcome={position?.optionId} chosenStake={position?.stake} chosenPending={!!position?.pending} onChoose={optionId=>{setSelection({marketId:m.id,optionId});track('bet_sheet_opened',marketFact(m.id));controller.warmPrediction(m.id);}} onAddIncentive={enabled&&controller.incentiveAvailable(m.id)?outcomeId=>openBounty(m,outcomeId):undefined}>
     {pendingBet?.marketIdentity===m.marketIdentity&&<BusyNote>{progress} your bet: {formatAssetAmount(pendingBet.amount??'0',marketAsset)} {marketAsset.symbol} on {m.options.find(o=>o.optionIndex===pendingBet.option)?.label??'your option'}…</BusyNote>}
     {adding?.marketId===m.id&&<BusyNote>Adding your bounty: {adding.amount} on {adding.label}…</BusyNote>}
     {!adding&&bountyNote?.marketId===m.id&&<p className="phone-feedback phone-bounty-note" role="status">{bountyNote.text}</p>}
    </PlotMarketCard>;
   })}</Fragment>)}
   {!snapshot.marketsLoaded&&!loadError&&<MarketSkeletons/>}
   {snapshot.marketsLoaded&&!liveMarkets.length&&!error&&!loadError&&(search||game?<EmptyState action={<Button type="button" variant="secondary" onClick={()=>{setQuery('');setGame(null);}}>See all markets</Button>}>No open markets{search?` for “${search}”`:''}{game?` in ${game.name}`:''}.</EmptyState>:<EmptyState>No markets available.</EmptyState>)}
  </div>:<div className="phone-bets">
   {ownPositions.map(({lane,account,position})=>{
    const market=snapshot.markets.find(m=>m.id===position.marketId);
    return market&&<PlotResolutionCard key={`${lane}:${position.marketId}`} market={market} asset={assetOf(market)} network={config?.network} account={account} position={position} paidBy={market.venue?.by}/>;
   })}
   {!ownPositions.length&&(snapshot.account||loadError?<EmptyState>{snapshot.account?'No bets yet.':'We could not load your bets.'}</EmptyState>:<MarketSkeletons>Loading your bets…</MarketSkeletons>)}
  </div>}
  {selection&&selected&&(()=>{
   const account=accountOf(selected);
   // Only a managed wallet with a receipt email tops up by card; Phantom pays from what it has.
   const canTopUp=!!selected.venue&&!!managedClient&&!!managed.email&&!!managed.checkout;
   return <BetSheet key={`${selection.marketId}:${selection.optionId}`} market={selected} optionId={selection.optionId} asset={assetOf(selected)} balance={accountFinalized(account)?BigInt(account.balance):null} stake={BigInt(account?.positions.find(p=>p.marketId===selection.marketId&&p.optionId===selection.optionId)?.stake??'0')} busy={busy} blocked={pending} onClose={()=>setSelection(null)} onConfirm={placeBet} onTopUp={canTopUp?startTopUp:undefined} bounty={offersBounty&&betBounty?.key===betKey?{quote:betBounty.quote,quoteError:betBounty.quoteError,paidBy:selected.venue?.by??'Byte'}:undefined}/>;
  })()}
  {bounty&&(()=>{
   const market=snapshot.markets.find(m=>m.id===bounty.marketId),incentive=market?.incentives?.options.find(o=>o.outcomeId===bounty.outcomeId);
   if(!market||!incentive)return null;
   const account=accountOf(market);
   return <IncentiveSheet key={`${bounty.marketId}:${bounty.outcomeId}`} title={market.title??'Untitled market'} outcomeTitle={market.options.find(o=>o.id===bounty.outcomeId)?.label??bounty.outcomeId} paidBy={market.venue?.by??'Byte'} incentive={incentive} asset={assetOf(market)} balance={accountFinalized(account)?BigInt(account.balance):null} quote={bounty.quote} quoteError={bounty.quoteError} busy={busy} onClose={()=>setBounty(null)} onAdd={addBounty}/>;
  })()}
  {topUp&&(()=>{
   const market=snapshot.markets.find(m=>m.id===topUp.marketId);
   return <BetTopUpSheet key={topUp.order.orderId} order={topUp.order} amount={formatAssetAmount(topUp.amount,market?assetOf(market):asset)} tone={market?.options.findIndex(o=>o.id===topUp.optionId)===1?'negative':'positive'} stage={topUp.stage} busy={busy} onConfirm={confirmTopUp} onClose={()=>setTopUp(null)}>{managed.checkout?.(topUp.order)}</BetTopUpSheet>;
  })()}
 </>;
}
export function PlotMarketPanel({wallet,canBet,onAccount,initialQuery,onQuery}:{wallet:string;canBet:boolean;onAccount?:(account:PlotAccount|null)=>void;initialQuery?:string;onQuery?:(query:string)=>void}){
 const managed=useManagedWallet();
 return <PlotMarketExperience key={wallet} wallet={wallet} canBet={canBet} onAccount={onAccount} initialQuery={initialQuery} onQuery={onQuery} managed={{ready:managed.status==='ready',wallet:managed.address,client:managed.client,status:managed.status,login:managed.login,logout:managed.logout,email:managed.email,checkout:managed.checkout}}/>;
}
