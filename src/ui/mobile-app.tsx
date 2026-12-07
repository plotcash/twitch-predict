import {parsePlotAccount,type PlotAccount} from '../plot/plot-account-client.js';
import {onUnauthorized} from '../plot/unauthorized.js';
import {formatAssetAmount,plotAsset} from '../markets/amount.js';
import type {Asset} from '../markets/provider.js';
import {useMarketProvider} from './use-market-provider.js';
import {hasPointsIdentity} from '../points-identity.js';
import {AuthGate,connectProvider} from './components/auth-gate.js';
import {mobileBrowser} from './lib/phantom-browser.js';
import {startPhantomMobile,finishPhantomMobile} from './lib/phantom-mobile.js';
import {usePhantomInstalled} from './lib/phantom-sign-in.js';
import {PlotLogo} from './components/plot.js';
import {lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {ArrowUpRight,UserRound,Layers3,Wallet} from 'lucide-react';
import {TwitchIcon,GoogleIcon,PhantomIcon} from './brand-icons.js';
import {LiquidGlass} from './vendor/opaline/liquid-glass.js';
import {ErrorState,LoadingState,MarketSkeletons} from './components/list-state.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {useActiveIndicator} from './vendor/opaline/use-active-indicator.js';
import {apiRequest,sessionToken} from './lib/session.js';
import {poll} from './lib/poll.js';
import {forgetVisit,track,trackFailure} from './lib/analytics.js';
import {createAccountClient,number} from './account-client.js';
import {startupFetch} from './lib/startup-prefetch.js';
import {enhancePointerGlow} from '@/components/ui/spotlight-card';
import {isAppTheme,type AppAccount,type AppTheme} from './mobile-app-data.js';
import {ManagedWalletProvider,useManagedWallet} from './managed-wallet-provider.js';
import {SESSION_ENDED_NOTICE,endProviderSession,sessionEnded} from './lib/session-end.js';
import {closedMessage} from './lib/other-devices.js';

// Panels load on demand so the first paint does not pay for web3.js, the market engine or the streamer tools.
// The market panel is its own chunk (the entry preloads it); the rest share the mobile-panels chunk.
const PlotMarketPanel=lazy(()=>import('./plot-market-panel.js').then(m=>({default:m.PlotMarketPanel})));
const PlotFundingPanel=lazy(()=>import('./mobile-panels.js').then(m=>({default:m.PlotFundingPanel})));
const PlotStreamerManager=lazy(()=>import('./mobile-panels.js').then(m=>({default:m.PlotStreamerManager})));
const StreamerChannelConfig=lazy(()=>import('./mobile-panels.js').then(m=>({default:m.StreamerChannelConfig})));
const client=createAccountClient('',{get:async()=>localStorage.getItem('pointsToken'),set:async value=>localStorage.setItem('pointsToken',value),clear:async()=>localStorage.removeItem('pointsToken')},startupFetch);
type AppSnapshot={account?:AppAccount};
const normalize=(value:string)=>value.trim().replace(/^@/,'').toLowerCase();
// Set by "Log out": a refresh in flight then gets a 401 that is not an ended session.
const loggingOut={current:false};

function useSnapshot(){
 const [snapshot,setSnapshot]=useState<AppSnapshot>({});
 const [loading,setLoading]=useState(true),[error,setError]=useState(''),[ended,setEnded]=useState(false);const busy=useRef(false),queued=useRef(false),mounted=useRef(true);
 const refresh:()=>Promise<void>=useCallback(async()=>{
  if(busy.current){queued.current=true;return;}busy.current=true;
  // A 401 on the token this read carried means the session expired or was closed elsewhere.
  const sent=localStorage.getItem('pointsToken');
  try{const account=await client.me().catch(error=>{if(mounted.current&&!loggingOut.current&&sessionEnded(sent,error,localStorage.getItem('pointsToken')))setEnded(true);if((error as {status?:number}).status===401||!localStorage.getItem('pointsToken'))return undefined;throw error;});if(mounted.current){if(hasPointsIdentity(account))setEnded(false);setSnapshot(hasPointsIdentity(account)?{account}:{});setError('');}}
  catch(e){if(mounted.current)setError(e instanceof Error?e.message:'We could not refresh.');}
  finally{busy.current=false;if(mounted.current){setLoading(false);if(queued.current){queued.current=false;void refresh();}}}
 },[]);
 // The server checks the token on every request, so this pace only bounds how soon the UI shows an ended session.
 useEffect(()=>{mounted.current=true;const stop=poll(refresh,()=>60_000);return()=>{mounted.current=false;stop();};},[refresh]);
 // Any 401 from /api/plot/v1/** re-reads the session now; busy/queued fold a burst of them into one extra read.
 useEffect(()=>onUnauthorized(()=>void refresh()),[refresh]);
 return {snapshot,loading,error,refresh,ended};
}
function Profile({snapshot,onRefresh,chainAccount,asset}:{snapshot:AppSnapshot;onRefresh:()=>Promise<void>|void;chainAccount:PlotAccount|null;asset:Asset}){
 const account=snapshot.account;
 // Provider-aware: Google renders disabled without server configuration instead of a broken button.
 const [googleConfigured,setGoogleConfigured]=useState<boolean|null>(null);
 const phantomInstalled=usePhantomInstalled();
 const openPhantomMobile=mobileBrowser()&&!phantomInstalled;
 // Streamer ownership is the only thing that opens the channel configuration block.
 // Linking Twitch happens in the accounts rows; this block only manages a channel that exists.
 const streamerChannel=account?.streamerChannels?.[0]??'';
 const [disconnecting,setDisconnecting]=useState(false);const [disconnectError,setDisconnectError]=useState('');
 // Linking a provider while signed in must not bounce the user back to the sign-in card.
 const [linking,setLinking]=useState('');
 const linkProvider=async(provider:'twitch'|'google'|'phantom')=>{
  setLinking(provider);setDisconnectError('');
  try{const url=await connectProvider(provider);if(url)location.assign(url);else await onRefresh();}
  catch(e){setDisconnectError((e as Error).message);}
  finally{setLinking('');}
 };
 const managed=useManagedWallet();
 const [leaving,setLeaving]=useState(false);
 const logOut=async()=>{
  setLeaving(true);loggingOut.current=true;
  // Leaving this device must work offline too; pending operations stay saved per wallet.
  await Promise.allSettled([client.authRequest('/api/account/logout',{}),managed.logout()]);
  for(const key of Object.keys(localStorage))if(['pointsToken','previousPointsToken','plotLoginMethod'].includes(key)||key.startsWith('plot.session.v1.'))localStorage.removeItem(key);
  sessionStorage.removeItem('plotSharedChannel');forgetVisit();
  location.replace('/app');
 };
 const disconnectTwitch=async()=>{
  setDisconnecting(true);setDisconnectError('');
  try{
   await apiRequest('/api/twitch/disconnect',{},{fallback:'Could not disconnect Twitch.'});
   await onRefresh();
  }catch(e){setDisconnectError((e as Error).message);}finally{setDisconnecting(false);}
 };
 const [closing,setClosing]=useState(false);const [closedText,setClosedText]=useState('');
 const closeOthers=async()=>{
  setClosing(true);setClosedText('');setDisconnectError('');
  try{const result=await client.authRequest<{closed:number}>('/api/account/sessions/close-others',{});setClosedText(closedMessage(result.closed));}
  catch(e){
   // This session no longer works: the regular refresh shows sign-in with the session-ended notice.
   if((e as {status?:number}).status===401){await onRefresh();return;}
   setDisconnectError((e as Error).message||'Could not sign out other devices.');
  }finally{setClosing(false);}
 };
 useEffect(()=>{let active=true;void fetch('/api/google/config').then(r=>r.json()).then((c:{configured:boolean})=>{if(active)setGoogleConfigured(c.configured);}).catch(()=>{if(active)setGoogleConfigured(false);});return()=>{active=false;};},[]);
 // Native profile display for every provider combination; a wallet never gates the identity name.
 const identityName=account?.twitch?.displayName??account?.google?.displayName??(account?.wallet?`${account.wallet.slice(0,4)}…${account.wallet.slice(-4)}`:'Your account');
 // The wallet row only offers to link one: its address means nothing to a viewer, and managed wallets are not Phantom.
 return <div className="phone-profile"><div className="phone-profile-identity"><div className="phone-avatar-large"><UserRound size={28}/></div><strong>{identityName}</strong>{!account?.twitch&&<a href="/app?connect=twitch#profile" className="phone-connect">Connect Twitch<ArrowUpRight size={16}/></a>}</div><div className="phone-profile-stats">{([['Plays',chainAccount?number(chainAccount.positions.length):'—'],['Claimed',chainAccount?`${formatAssetAmount(chainAccount.positions.filter(p=>p.claimed&&p.payout!==null).reduce((sum,p)=>sum+BigInt(p.payout!),0n).toString(),asset)} ${asset.symbol}`:'—']]).map(([label,value])=><Glass key={label}><span>{label}</span><strong>{value}</strong></Glass>)}</div><section className="phone-connected" aria-label="Connected accounts"><h2 className="phone-sr-only">Connected accounts</h2>{([["Twitch",account?.twitch?`@${account.twitch.login}`:'Not connected','/app?connect=twitch#profile',<TwitchIcon size={20}/>],...(account?.wallet?[]:[["Phantom",'Not connected','/app?connect=phantom#profile',<PhantomIcon size={20}/>]]),["Google",account?.google?account.google.email??account.google.displayName:'Not connected',undefined,<GoogleIcon size={20}/>]] as [string,string,string|undefined,React.ReactNode][]).map(([label,status,href,icon])=>{const isGoogle=label==='Google';const unavailable=isGoogle&&googleConfigured===false;const link=isGoogle?(googleConfigured?'/app?connect=google#profile':undefined):href;const connected=status!=='Not connected';return <div key={label} className="phone-connected-row" data-connected={connected?'true':'false'}><span className="phone-connected-icon" aria-hidden="true">{icon}</span><span className="phone-connected-label">{label}</span><small className="phone-connected-status">{unavailable?'Not available':status}</small>{!connected&&link&&!unavailable&&(label==='Phantom'&&openPhantomMobile?<button type="button" className="phone-connected-action" onClick={()=>startPhantomMobile(account?.id??null)}>Connect</button>:<button type="button" className="phone-connected-action" disabled={!!linking} onClick={()=>void linkProvider(label==='Twitch'?'twitch':label==='Phantom'?'phantom':'google')}>{linking===(label==='Twitch'?'twitch':label==='Phantom'?'phantom':'google')?'Connecting…':'Connect'}</button>)}{connected&&label==='Twitch'&&<button type="button" className="phone-connected-action phone-connected-disconnect" disabled={disconnecting} onClick={()=>void disconnectTwitch()}>{disconnecting?'Disconnecting…':'Disconnect'}</button>}{unavailable&&<small className="phone-connected-action" aria-disabled="true">Coming soon</small>}</div>;})}</section>{account&&streamerChannel&&<Suspense fallback={<LoadingState/>}><StreamerChannelConfig login={streamerChannel}/></Suspense>}{!streamerChannel&&account?.hasChannelMarketHistory&&account.twitch&&<Suspense fallback={<LoadingState/>}><PlotStreamerManager broadcaster={account.twitch.id} channel={account.twitch.login} readOnly/></Suspense>}<section className="phone-sessions" aria-label="Other devices"><button type="button" className="phone-logout" disabled={closing} onClick={()=>void closeOthers()}>{closing?'Signing out…':'Sign out other devices'}</button>{closedText&&<p role="status" className="phone-sessions-status">{closedText}</p>}</section>{disconnectError&&<ErrorState>{disconnectError}</ErrorState>}<button type="button" className="phone-logout" disabled={leaving} onClick={()=>void logOut()}>{leaving?'Logging out…':'Log out'}</button></div>;
}

type Page='bets'|'profile'|'wallet';
const pageFromHash=():Page=>location.hash==='#balance'?'wallet':location.hash==='#profile'?'profile':'bets';
const validChannel=(channel:string)=>/^[a-z0-9_]{1,40}$/.test(channel);

export function PhoneApp({theme='ember'}:{theme?:AppTheme}){
 const {snapshot,loading,error,refresh,ended}=useSnapshot();
 const managed=useManagedWallet(),providerCleared=useRef(false);
 // An ended Plot session also ends the managed provider session once, after its SDK loaded.
 useEffect(()=>{
  if(!ended){providerCleared.current=false;return;}
  if(providerCleared.current||managed.status==='loading')return;
  providerCleared.current=true;void endProviderSession(managed.logout);
 },[ended,managed.status]);
 const [page,setPage]=useState<Page>(pageFromHash);
 const requestedChannel=normalize(new URLSearchParams(location.search).get('channel')??'');
 const sharedChannel=validChannel(requestedChannel)?requestedChannel:sessionStorage.getItem('plotSharedChannel')??'';
 const [initialChannel]=useState(validChannel(sharedChannel)?sharedChannel:'');
 // A shared channel link opens the feed on that channel; the viewer can clear the search.
 const marketQuery=useRef(initialChannel);
 const [message,setMessage]=useState(''),[authError,setAuthError]=useState('');
 const app=useRef<HTMLDivElement>(null),content=useRef<HTMLDivElement>(null),nav=useRef<HTMLElement>(null);
 const indicator=useActiveIndicator(nav,'[aria-current="page"]');
 const {config,current}=useMarketProvider();
 const asset=current?.asset??plotAsset;
 // The header shows the current provider's account; the default account is PLOT's.
 const accountPath=current&&config&&current.id!==config.id?`/api/plot/v1/account?providerId=${encodeURIComponent(current.id)}`:'/api/plot/v1/account';
 const [chainAccount,setChainAccount]=useState<PlotAccount|null>(null);
 useEffect(()=>{
  const wallet=snapshot.account?.wallet;
  if(!wallet){setChainAccount(null);return;}
  // The viewer's market panel shares its account read with the header.
  if(page==='bets'&&!snapshot.account?.streamerChannels?.length)return;
  let active=true,requestId=0;
  const load=async()=>{
   const current=++requestId;
   const account=await apiRequest(accountPath).then(value=>parsePlotAccount(value,wallet)).catch(()=>null);
   if(active&&current===requestId)setChainAccount(account?.readStatus==='finalized'?account:null);
  };
  const reload=()=>void load(),stop=poll(load,()=>page==='wallet'?5000:10000);
  window.addEventListener('market-account-changed',reload);
  return()=>{active=false;stop();window.removeEventListener('market-account-changed',reload);};
 },[snapshot.account?.wallet,snapshot.account?.streamerChannels?.length,page,accountPath]);
 const [phantomSignUrl,setPhantomSignUrl]=useState('');
 const isStreamer=!!snapshot.account?.streamerChannels?.length;
 useEffect(()=>{const params=new URLSearchParams(location.search);if(!params.has('phantom_state'))return;history.replaceState(null,'',`${location.pathname}#profile`);setPage('profile');const joining=!sessionToken();void finishPhantomMobile(params).then(result=>{if(result==='connected'){if(joining)track('signed_in',{method:'phantom'});void refresh();}else setPhantomSignUrl(result);}).catch(problem=>{if(joining)trackFailure('login','sign',problem);setAuthError((problem as Error).message);});},[refresh]);

 useEffect(()=>{if(validChannel(requestedChannel))sessionStorage.setItem('plotSharedChannel',requestedChannel);},[requestedChannel]);
 useEffect(()=>{if(!app.current||theme==='ember')return;return enhancePointerGlow(app.current);},[theme]);
 useEffect(()=>{const change=()=>setPage(pageFromHash());window.addEventListener('hashchange',change);return()=>window.removeEventListener('hashchange',change);},[]);
 useEffect(()=>{
  const params=new URLSearchParams(location.search);
 if(!params.has('twitch_ticket')&&!params.has('twitch_error')&&!params.has('google_ticket')&&!params.has('google_error'))return;
 const googleTicket=params.get('google_ticket'),googleError=params.get('google_error');
  const ticket=params.get('twitch_ticket'),cancelled=params.get('twitch_error')==='canceled';params.delete('twitch_ticket');params.delete('twitch_error');params.delete('google_ticket');params.delete('google_error');const query=params.toString();history.replaceState(null,'',`${location.pathname}${initialChannel?`?channel=${encodeURIComponent(initialChannel)}`:query?'?'+query:''}${initialChannel?'#markets':'#profile'}`);setPage(initialChannel?'bets':'profile');
 if(googleError){setAuthError(googleError==='canceled'?'You canceled the Google connection.':'Could not complete the Google connection.');return;}
 if(googleTicket){let activeG=true;void client.request<{token:string}>('/api/google/complete',{ticket:googleTicket}).then(result=>{if(!activeG)return;if(result?.token){const joining=!sessionToken();localStorage.setItem('pointsToken',result.token);if(joining)track('signed_in',{method:'google'});}void refresh();}).catch(error=>{if(activeG)setAuthError(error instanceof Error?error.message:'Could not complete the Google connection.');});return()=>{activeG=false;};}
  if(!ticket){setAuthError(cancelled?'You canceled the Twitch connection.':'Could not complete the connection.');return;}
  // Link completion carries the session bearer when one exists (link flow); the login flow completes without one.
  let active=true;void client.request<{token:string}>('/api/twitch/complete',{ticket},localStorage.getItem('pointsToken')??undefined).then(result=>{if(!active)return;
   // Social-first logins create a brand-new session: persist the returned token before refreshing.
   if(result?.token){const joining=!sessionToken();localStorage.setItem('pointsToken',result.token);if(joining)track('signed_in',{method:'twitch'});}
   void refresh();
  }).catch(error=>{if(active)setAuthError(error instanceof Error?error.message:'Could not complete the connection.');});return()=>{active=false;};
 },[refresh]);
 const go=(next:Page)=>{setPage(next);setMessage('');content.current?.scrollTo({top:0});history.replaceState(null,'',`${location.pathname}${location.search}#${next==='bets'?'markets':next==='wallet'?'balance':'profile'}`);};
 const follow=async(channel:string)=>{await client.request('/api/channels',{channel},sessionToken());await refresh();};
 const followedShared=useRef('');
 useEffect(()=>{if(!initialChannel||!hasPointsIdentity(snapshot.account)||followedShared.current===initialChannel)return;followedShared.current=initialChannel;void follow(initialChannel).then(()=>{sessionStorage.removeItem('plotSharedChannel');}).catch(problem=>{followedShared.current='';setMessage(`Could not follow @${initialChannel}: ${(problem as Error).message}`);});},[initialChannel,snapshot.account?.id]);
 const signedIn=hasPointsIdentity(snapshot.account);
 // Coming back from a provider is the same visit, not a new one.
 const [returning]=useState(()=>['twitch_ticket','twitch_error','google_ticket','google_error','bot_ticket','bot_error','phantom_state'].some(name=>new URLSearchParams(location.search).has(name)));
 const opened=useRef(returning);
 useEffect(()=>{if(loading||opened.current)return;opened.current=true;track('app_opened',{entry:initialChannel?'shared_channel':'direct',...(initialChannel?{channel:initialChannel}:{}),signed_in:signedIn});},[loading,signedIn,initialChannel]);
 const screen=()=>{
  if(loading)return <LoadingState/>;
  // A failed first read is not a signed-out session.
  if(error&&!snapshot.account)return <ErrorState onRetry={()=>void refresh()}>{error}</ErrorState>;
  if(!signedIn)return <AuthGate notice={ended?SESSION_ENDED_NOTICE:undefined} onSignedIn={async()=>{await refresh();setPage('bets');history.replaceState(null,'',`${location.pathname}${initialChannel?`?channel=${encodeURIComponent(initialChannel)}`:''}#markets`);}}/>;
  if(page==='wallet')return <Suspense fallback={<LoadingState/>}><PlotFundingPanel wallet={snapshot.account?.wallet??null}/></Suspense>;
  if(page==='profile')return <Profile snapshot={snapshot} onRefresh={refresh} chainAccount={chainAccount} asset={asset}/>;
  if(isStreamer&&snapshot.account?.twitch)return <Suspense fallback={<MarketSkeletons/>}><PlotStreamerManager broadcaster={snapshot.account.twitch.id} channel={snapshot.account.twitch.login}/></Suspense>;
  if(snapshot.account?.wallet)return <Suspense fallback={<MarketSkeletons/>}><PlotMarketPanel wallet={snapshot.account.wallet} canBet={!isStreamer} onAccount={setChainAccount} initialQuery={marketQuery.current} onQuery={value=>{marketQuery.current=value;}}/></Suspense>;
  return <p role="status">Sign in to see your markets.</p>;
 };
 return <div ref={app} className={`phone-app theme-${theme}`} data-signed-in={signedIn?'true':'false'}>
  <LiquidGlass refraction={0} blur={16} tint="var(--nav-surface)" className="phone-nav-shell"><div className="phone-top"><PlotLogo className="phone-brand"/><div className="phone-balance" hidden={!signedIn}><strong id="own-balance">{chainAccount?.balance!==null&&chainAccount?.balance!==undefined?formatAssetAmount(chainAccount.balance,asset):'—'}<small> {asset.symbol}</small></strong></div></div><nav ref={nav} className="phone-nav" data-destinations={3} aria-label="Sections" hidden={!signedIn}>{indicator&&<span className="phone-nav-indicator" aria-hidden="true" style={{left:indicator.left,width:indicator.width}}/>}{([['bets','My bets',Layers3],['wallet','Balance',Wallet],['profile','My profile',UserRound]] as const).map(([value,label,Icon])=><button key={value} type="button" aria-current={page===value?'page':undefined} onClick={()=>go(value)}><Icon size={17}/>{label}</button>)}</nav></LiquidGlass>
  <div ref={content} className="phone-content" role="main" aria-label={page==='wallet'?'Balance':page==='bets'?'Bets':'Profile'}><h1 className="phone-sr-only">{page==='wallet'?'Balance':page==='bets'?'My bets':'My profile'}</h1>{authError&&<ErrorState>{authError}</ErrorState>}{message&&<ErrorState>{message}</ErrorState>}{phantomSignUrl&&<a className="phone-connect" href={phantomSignUrl}>Continue in Phantom to sign</a>}
   {screen()}
  </div>
 </div>;
}
export function PhonePage(){
 const theme=new URLSearchParams(location.search).get('theme');
 return <ManagedWalletProvider><PhoneApp theme={isAppTheme(theme)?theme:'ember'}/></ManagedWalletProvider>;
}
