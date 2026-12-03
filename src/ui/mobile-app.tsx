import {PlotFundingPanel} from './plot-funding-panel.js';
import {PlotMarketPanel} from './plot-market-panel.js';
import {parsePlotAccount,type PlotAccount} from '../plot/plot-account-client.js';
import {formatAssetAmount,plotAsset} from '../markets/amount.js';
import type {Asset} from '../markets/provider.js';
import {useMarketProvider} from './use-market-provider.js';
import {hasPointsIdentity} from '../points-identity.js';
import {AuthGate,connectProvider} from './components/auth-gate.js';
import {StreamerChannelConfig} from './components/streamer-config.js';
import {mobileBrowser} from './lib/phantom-browser.js';
import {startPhantomMobile,finishPhantomMobile} from './lib/phantom-mobile.js';
import {PlotLogo} from './components/plot.js';
import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowUpRight,UserRound,Layers3,Loader2,Wallet} from 'lucide-react';
import {TwitchIcon,GoogleIcon,PhantomIcon} from './brand-icons.js';
import {LiquidGlass} from './vendor/opaline/liquid-glass.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {useActiveIndicator} from './vendor/opaline/use-active-indicator.js';
import {createAccountClient,number} from './account-client.js';
import {enhancePointerGlow} from '@/components/ui/spotlight-card';
import {isAppTheme,type AppAccount,type AppTheme} from './mobile-app-data.js';
import {PlotStreamerManager} from './plot-streamer-manager.js';
import {ManagedWalletProvider,useManagedWallet} from './managed-wallet-provider.js';

const client=createAccountClient('',{get:async()=>localStorage.getItem('pointsToken'),set:async value=>localStorage.setItem('pointsToken',value),clear:async()=>localStorage.removeItem('pointsToken')});
type AppSnapshot={account?:AppAccount};
const normalize=(value:string)=>value.trim().replace(/^@/,'').toLowerCase();

function useSnapshot(){
 const [snapshot,setSnapshot]=useState<AppSnapshot>({});
 const [loading,setLoading]=useState(true),[error,setError]=useState('');const busy=useRef(false),queued=useRef(false),mounted=useRef(true);
 const refresh:()=>Promise<void>=useCallback(async()=>{
  if(busy.current){queued.current=true;return;}busy.current=true;
  try{const account=await client.me().catch(error=>{if((error as {status?:number}).status===401||!localStorage.getItem('pointsToken'))return undefined;throw error;});if(mounted.current){setSnapshot(hasPointsIdentity(account)?{account}:{});setError('');}}
  catch(e){if(mounted.current)setError(e instanceof Error?e.message:'We could not refresh.');}
  finally{busy.current=false;if(mounted.current){setLoading(false);if(queued.current){queued.current=false;void refresh();}}}
 },[]);
 useEffect(()=>{mounted.current=true;void refresh();const timer=setInterval(()=>void refresh(),10000);return()=>{mounted.current=false;clearInterval(timer);};},[refresh]);
 return {snapshot,loading,error,refresh};
}
function Profile({snapshot,onRefresh,chainAccount,asset}:{snapshot:AppSnapshot;onRefresh:()=>Promise<void>|void;chainAccount:PlotAccount|null;asset:Asset}){
 const account=snapshot.account;
 // Provider-aware: Google renders disabled without server configuration instead of a broken button.
 const [googleConfigured,setGoogleConfigured]=useState<boolean|null>(null);
 const phantomAvailable=()=>!!(window as unknown as {phantom?:{solana?:{isPhantom?:boolean}}}).phantom?.solana?.isPhantom;
 const [phantomInstalled,setPhantomInstalled]=useState(phantomAvailable);
 useEffect(()=>{const timer=setInterval(()=>setPhantomInstalled(phantomAvailable()),500);return()=>clearInterval(timer);},[]);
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
  setLeaving(true);
  // Leaving this device must work offline too; pending operations stay saved per wallet.
  await Promise.allSettled([client.authRequest('/api/account/logout',{}),managed.logout()]);
  for(const key of Object.keys(localStorage))if(['pointsToken','previousPointsToken','plotLoginMethod'].includes(key)||key.startsWith('plot.session.v1.'))localStorage.removeItem(key);
  sessionStorage.removeItem('plotSharedChannel');
  location.replace('/app');
 };
 const disconnectTwitch=async()=>{
  setDisconnecting(true);setDisconnectError('');
  try{
   const r=await fetch('/api/twitch/disconnect',{method:'POST',headers:{'content-type':'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`}});
   const data=await r.json().catch(()=>({}));
   if(!r.ok)throw new Error((data as {error?:string}).error??'Could not disconnect Twitch.');
   await onRefresh();
  }catch(e){setDisconnectError((e as Error).message);}finally{setDisconnecting(false);}
 };
 useEffect(()=>{let active=true;void fetch('/api/google/config').then(r=>r.json()).then((c:{configured:boolean})=>{if(active)setGoogleConfigured(c.configured);}).catch(()=>{if(active)setGoogleConfigured(false);});return()=>{active=false;};},[]);
 // Native profile display for every provider combination; a wallet never gates the identity name.
 const identityName=account?.twitch?.displayName??account?.google?.displayName??(account?.wallet?`${account.wallet.slice(0,4)}…${account.wallet.slice(-4)}`:'Your account');
 return <div className="phone-profile"><div className="phone-profile-identity"><div className="phone-avatar-large"><UserRound size={28}/></div><strong>{identityName}</strong>{!account?.twitch&&<a href="/app?connect=twitch#profile" className="phone-connect">Connect Twitch<ArrowUpRight size={16}/></a>}</div><div className="phone-profile-stats">{([['Plays',chainAccount?number(chainAccount.positions.length):'—'],['Claimed',chainAccount?`${formatAssetAmount(chainAccount.positions.filter(p=>p.claimed&&p.payout!==null).reduce((sum,p)=>sum+BigInt(p.payout!),0n).toString(),asset)} ${asset.symbol}`:'—']]).map(([label,value])=><Glass key={label}><span>{label}</span><strong>{value}</strong></Glass>)}</div><section className="phone-connected" aria-label="Connected accounts"><h2 className="phone-sr-only">Connected accounts</h2>{([["Twitch",account?.twitch?`@${account.twitch.login}`:'Not connected','/app?connect=twitch#profile',<TwitchIcon size={20}/>],["Phantom",account?.wallet?`${account.wallet.slice(0,4)}…${account.wallet.slice(-4)}`:'Not connected','/app?connect=phantom#profile',<PhantomIcon size={20}/>],["Google",account?.google?account.google.email??account.google.displayName:'Not connected',undefined,<GoogleIcon size={20}/>]] as [string,string,string|undefined,React.ReactNode][]).map(([label,status,href,icon])=>{const isGoogle=label==='Google';const unavailable=isGoogle&&googleConfigured===false;const link=isGoogle?(googleConfigured?'/app?connect=google#profile':undefined):href;const connected=status!=='Not connected';return <div key={label} className="phone-connected-row" data-connected={connected?'true':'false'}><span className="phone-connected-icon" aria-hidden="true">{icon}</span><span className="phone-connected-label">{label}</span><small className="phone-connected-status">{unavailable?'Not available':status}</small>{!connected&&link&&!unavailable&&(label==='Phantom'&&openPhantomMobile?<button type="button" className="phone-connected-action" onClick={()=>startPhantomMobile(account?.id??null)}>Connect</button>:<button type="button" className="phone-connected-action" disabled={!!linking} onClick={()=>void linkProvider(label==='Twitch'?'twitch':label==='Phantom'?'phantom':'google')}>{linking===(label==='Twitch'?'twitch':label==='Phantom'?'phantom':'google')?'Connecting…':'Connect'}</button>)}{connected&&label==='Twitch'&&<button type="button" className="phone-connected-action phone-connected-disconnect" disabled={disconnecting} onClick={()=>void disconnectTwitch()}>{disconnecting?'Disconnecting…':'Disconnect'}</button>}{unavailable&&<small className="phone-connected-action" aria-disabled="true">Coming soon</small>}</div>;})}</section>{account&&streamerChannel&&<StreamerChannelConfig login={streamerChannel}/>}{!streamerChannel&&account?.hasChannelMarketHistory&&account.twitch&&<PlotStreamerManager broadcaster={account.twitch.id} channel={account.twitch.login} readOnly/>}{disconnectError&&<p className="phone-error" role="alert">{disconnectError}</p>}<button type="button" className="phone-logout" disabled={leaving} onClick={()=>void logOut()}>{leaving?'Logging out…':'Log out'}</button></div>;
}

type Page='bets'|'profile'|'wallet';
const pageFromHash=():Page=>location.hash==='#balance'?'wallet':location.hash==='#profile'?'profile':'bets';
const validChannel=(channel:string)=>/^[a-z0-9_]{1,40}$/.test(channel);

export function PhoneApp({theme='ember'}:{theme?:AppTheme}){
 const {snapshot,loading,error,refresh}=useSnapshot();
 const [page,setPage]=useState<Page>(pageFromHash);
 const requestedChannel=normalize(new URLSearchParams(location.search).get('channel')??'');
 const sharedChannel=validChannel(requestedChannel)?requestedChannel:sessionStorage.getItem('plotSharedChannel')??'';
 const [initialChannel]=useState(validChannel(sharedChannel)?sharedChannel:'');
 // A shared channel link opens the feed on that channel; the viewer can clear the search.
 const marketQuery=useRef(initialChannel);
 const [message,setMessage]=useState(''),[authError,setAuthError]=useState('');
 const app=useRef<HTMLDivElement>(null),content=useRef<HTMLDivElement>(null),nav=useRef<HTMLElement>(null);
 const indicator=useActiveIndicator(nav,'[aria-current="page"]');
 const {config}=useMarketProvider();
 const asset=config?.asset??plotAsset;
 const [chainAccount,setChainAccount]=useState<PlotAccount|null>(null);
 useEffect(()=>{
  let active=true,timer:ReturnType<typeof setTimeout>;
  const wallet=snapshot.account?.wallet;
  if(!wallet){setChainAccount(null);return;}
  // The viewer's market panel shares its account read with the header.
  if(page==='bets'&&!snapshot.account?.streamerChannels?.length)return;
  const abort=new AbortController();
  let requestId=0;
  const load=async()=>{
   const current=++requestId;
   clearTimeout(timer);
   try{
    const response=await fetch('/api/plot/v1/account',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`},signal:abort.signal});
    if(!response.ok)throw new Error('PLOT account unavailable');
    const account=parsePlotAccount(await response.json(),wallet);
    if(active&&current===requestId)setChainAccount(account.readStatus==='finalized'?account:null);
   }catch{if(active&&current===requestId)setChainAccount(null);}
   finally{if(active&&current===requestId)timer=setTimeout(()=>void load(),5000);}
  };
  const reload=()=>void load();
  window.addEventListener('market-account-changed',reload);
  void load();
  return()=>{active=false;abort.abort();clearTimeout(timer);window.removeEventListener('market-account-changed',reload);};
 },[snapshot.account?.wallet,snapshot.account?.streamerChannels?.length,page]);
 const [phantomSignUrl,setPhantomSignUrl]=useState('');
 const isStreamer=!!snapshot.account?.streamerChannels?.length;
 useEffect(()=>{const params=new URLSearchParams(location.search);if(!params.has('phantom_state'))return;history.replaceState(null,'',`${location.pathname}#profile`);setPage('profile');void finishPhantomMobile(params).then(result=>{if(result==='connected')void refresh();else setPhantomSignUrl(result);}).catch(problem=>setAuthError((problem as Error).message));},[refresh]);

 useEffect(()=>{if(validChannel(requestedChannel))sessionStorage.setItem('plotSharedChannel',requestedChannel);},[requestedChannel]);
 useEffect(()=>{if(!app.current||theme==='ember')return;return enhancePointerGlow(app.current);},[theme]);
 useEffect(()=>{const change=()=>setPage(pageFromHash());window.addEventListener('hashchange',change);return()=>window.removeEventListener('hashchange',change);},[]);
 useEffect(()=>{
  const params=new URLSearchParams(location.search);
 if(!params.has('twitch_ticket')&&!params.has('twitch_error')&&!params.has('google_ticket')&&!params.has('google_error'))return;
 const googleTicket=params.get('google_ticket'),googleError=params.get('google_error');
  const ticket=params.get('twitch_ticket'),cancelled=params.get('twitch_error')==='canceled';params.delete('twitch_ticket');params.delete('twitch_error');params.delete('google_ticket');params.delete('google_error');const query=params.toString();history.replaceState(null,'',`${location.pathname}${initialChannel?`?channel=${encodeURIComponent(initialChannel)}`:query?'?'+query:''}${initialChannel?'#markets':'#profile'}`);setPage(initialChannel?'bets':'profile');
 if(googleError){setAuthError(googleError==='canceled'?'You canceled the Google connection.':'Could not complete the Google connection.');return;}
 if(googleTicket){let activeG=true;void client.request<{token:string}>('/api/google/complete',{ticket:googleTicket}).then(result=>{if(!activeG)return;if(result?.token)localStorage.setItem('pointsToken',result.token);void refresh();}).catch(error=>{if(activeG)setAuthError(error instanceof Error?error.message:'Could not complete the Google connection.');});return()=>{activeG=false;};}
  if(!ticket){setAuthError(cancelled?'You canceled the Twitch connection.':'Could not complete the connection.');return;}
  // Link completion carries the session bearer when one exists (link flow); the login flow completes without one.
  let active=true;void client.request<{token:string}>('/api/twitch/complete',{ticket},localStorage.getItem('pointsToken')??undefined).then(result=>{if(!active)return;
   // Social-first logins create a brand-new session: persist the returned token before refreshing.
   if(result?.token)localStorage.setItem('pointsToken',result.token);
   void refresh();
  }).catch(error=>{if(active)setAuthError(error instanceof Error?error.message:'Could not complete the connection.');});return()=>{active=false;};
 },[refresh]);
 const go=(next:Page)=>{setPage(next);setMessage('');content.current?.scrollTo({top:0});history.replaceState(null,'',`${location.pathname}${location.search}#${next==='bets'?'markets':next==='wallet'?'balance':'profile'}`);};
 const follow=async(channel:string)=>{await client.request('/api/channels',{channel},localStorage.getItem('pointsToken')??'');await refresh();};
 const followedShared=useRef('');
 useEffect(()=>{if(!initialChannel||!hasPointsIdentity(snapshot.account)||followedShared.current===initialChannel)return;followedShared.current=initialChannel;void follow(initialChannel).then(()=>{sessionStorage.removeItem('plotSharedChannel');}).catch(problem=>{followedShared.current='';setMessage(`Could not follow @${initialChannel}: ${(problem as Error).message}`);});},[initialChannel,snapshot.account?.id]);
 const signedIn=hasPointsIdentity(snapshot.account);
 const screen=()=>{
  if(loading)return <div className="phone-loading" role="status"><Loader2 size={20} className="phone-spin"/>Loading…</div>;
  // A failed first read is not a signed-out session.
  if(error&&!snapshot.account)return <div className="phone-error" role="alert">{error}<button type="button" onClick={()=>void refresh()}>Retry</button></div>;
  if(!signedIn)return <AuthGate onSignedIn={async()=>{await refresh();setPage('bets');history.replaceState(null,'',`${location.pathname}${initialChannel?`?channel=${encodeURIComponent(initialChannel)}`:''}#markets`);}}/>;
  if(page==='wallet')return <PlotFundingPanel wallet={snapshot.account?.wallet??null}/>;
  if(page==='profile')return <Profile snapshot={snapshot} onRefresh={refresh} chainAccount={chainAccount} asset={asset}/>;
  if(isStreamer&&snapshot.account?.twitch)return <PlotStreamerManager broadcaster={snapshot.account.twitch.id} channel={snapshot.account.twitch.login}/>;
  if(snapshot.account?.wallet)return <PlotMarketPanel wallet={snapshot.account.wallet} canBet={!isStreamer} onAccount={setChainAccount} initialQuery={marketQuery.current} onQuery={value=>{marketQuery.current=value;}}/>;
  return <p role="status">Sign in to see your markets.</p>;
 };
 return <div ref={app} className={`phone-app theme-${theme}`} data-signed-in={signedIn?'true':'false'}>
  <LiquidGlass refraction={0} blur={16} tint="var(--nav-surface)" className="phone-nav-shell"><div className="phone-top"><PlotLogo className="phone-brand"/><div className="phone-balance" hidden={!signedIn}><strong id="own-balance">{chainAccount?.balance!==null&&chainAccount?.balance!==undefined?formatAssetAmount(chainAccount.balance,asset):'—'}<small> {asset.symbol}</small></strong></div></div><nav ref={nav} className="phone-nav" data-destinations={3} aria-label="Sections" hidden={!signedIn}>{indicator&&<span className="phone-nav-indicator" aria-hidden="true" style={{left:indicator.left,width:indicator.width}}/>}{([['bets','My bets',Layers3],['wallet','Balance',Wallet],['profile','My profile',UserRound]] as const).map(([value,label,Icon])=><button key={value} type="button" aria-current={page===value?'page':undefined} onClick={()=>go(value)}><Icon size={17}/>{label}</button>)}</nav></LiquidGlass>
  <div ref={content} className="phone-content" role="main" aria-label={page==='wallet'?'Balance':page==='bets'?'Bets':'Profile'}><h1 className="phone-sr-only">{page==='wallet'?'Balance':page==='bets'?'My bets':'My profile'}</h1>{authError&&<p className="phone-error" role="alert">{authError}</p>}{message&&<p className="phone-error" role="alert">{message}</p>}{phantomSignUrl&&<a className="phone-connect" href={phantomSignUrl}>Continue in Phantom to sign</a>}
   {screen()}
  </div>
 </div>;
}
export function PhonePage(){
 const theme=new URLSearchParams(location.search).get('theme');
 return <ManagedWalletProvider><PhoneApp theme={isAppTheme(theme)?theme:'ember'}/></ManagedWalletProvider>;
}
