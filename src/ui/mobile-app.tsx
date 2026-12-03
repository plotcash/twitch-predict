import {PlotFundingPanel} from './plot-funding-panel.js';
import {PlotMarketPanel} from './plot-market-panel.js';
import {parsePlotAccount,type PlotAccount} from '../plot/plot-account-client.js';
import {formatAssetAmount,plotAsset} from '../markets/amount.js';
import type {Asset} from '../markets/provider.js';
import {useMarketProvider} from './use-market-provider.js';
import {PointsResolution} from './points-resolution.js';
import {hasPointsIdentity} from '../points-identity.js';
import {AuthGate,connectProvider} from './components/auth-gate.js';
import {StreamerChannelConfig} from './components/streamer-config.js';
import {mobileBrowser} from './lib/phantom-browser.js';
import {startPhantomMobile,finishPhantomMobile} from './lib/phantom-mobile.js';
import {PreviewHeader} from './components/preview-header.js';
import {PlotLogo} from './components/plot.js';
import {UserMarketCard,BetSheet,type Selection} from './components/user-market-card.js';
import {useCallback,useEffect,useId,useMemo,useRef,useState} from 'react';
import {Search,X,Check,ArrowUpRight,UserRound,Layers3,Plus,Loader2,Wallet} from 'lucide-react';
import {TwitchIcon,GoogleIcon,PhantomIcon} from './brand-icons.js';
import {AnimatedBackdrop,backdropOptions,isBackdrop,type Backdrop} from './vendor/backgrounds/animated-backdrop.js';
import {MarketDetail,detailLayouts,isDetailLayout,type DetailLayout} from './market-detail.js';
import {Button} from './components/button.js';
import {LiquidGlass} from './vendor/opaline/liquid-glass.js';
import {PhoneGlass as Glass} from './components/phone-glass.js';
import {useActiveIndicator} from './vendor/opaline/use-active-indicator.js';
import {createAccountClient,number} from './account-client.js';
import {enhancePointerGlow} from '@/components/ui/spotlight-card';
import {appThemes,applyDemoBet,demoSnapshot,isAppTheme,type AppMarket,type AppSnapshot,type AppTheme} from './mobile-app-data.js';
import {PlotStreamerManager} from './plot-streamer-manager.js';
import {ManagedWalletProvider} from './managed-wallet-provider.js';

type SearchResult={login:string;displayName:string;live:boolean};

const client=createAccountClient('',{get:async()=>localStorage.getItem('pointsToken'),set:async value=>localStorage.setItem('pointsToken',value),clear:async()=>localStorage.removeItem('pointsToken')});
const normalize=(value:string)=>value.trim().replace(/^@/,'').toLowerCase();


function useSnapshot(demo:boolean){
 const [snapshot,setSnapshot]=useState<AppSnapshot>(()=>demo?demoSnapshot():{markets:[],followed:[]});
 const [loading,setLoading]=useState(!demo),[error,setError]=useState('');const busy=useRef(false),queued=useRef(false),mounted=useRef(true);
 const refresh:()=>Promise<void>=useCallback(async()=>{
  if(demo)return;if(busy.current){queued.current=true;return;}busy.current=true;
  try{const [channels,account]=await Promise.all([client.request<{channels:string[]}>('/api/channels').catch(()=>({channels:[]})),client.me().catch(error=>{if((error as {status?:number}).status===401||!localStorage.getItem('pointsToken'))return undefined;throw error;})]);if(mounted.current){setSnapshot(hasPointsIdentity(account)?{markets:[],account,followed:channels.channels}:{markets:[],followed:[]});setError('');}}
  catch(e){if(mounted.current)setError(e instanceof Error?e.message:'We could not refresh.');}
  finally{busy.current=false;if(mounted.current){setLoading(false);if(queued.current){queued.current=false;void refresh();}}}
 },[demo]);
 useEffect(()=>{mounted.current=true;void refresh();if(demo)return;const timer=setInterval(()=>void refresh(),10000);return()=>{mounted.current=false;clearInterval(timer);};},[demo,refresh]);
 return {snapshot,setSnapshot,loading,error,refresh};
}
function StreamerSearch({snapshot,demo,query,setQuery,selected,setSelected,onFollow}:{snapshot:AppSnapshot;demo:boolean;query:string;setQuery:(value:string)=>void;selected:string;setSelected:(value:string)=>void;onFollow:(channel:string)=>Promise<void>}){
 const [open,setOpen]=useState(false),[remote,setRemote]=useState<SearchResult[]>([]),[cursor,setCursor]=useState(-1),[searching,setSearching]=useState(false),[error,setError]=useState(''),[following,setFollowing]=useState('');
 const input=useRef<HTMLInputElement>(null),root=useRef<HTMLDivElement>(null);const id=useId();const q=normalize(query);
 const local=useMemo(()=>[...new Set([...snapshot.followed,...snapshot.markets.map(m=>m.prediction.channel)])].filter(name=>name.includes(q)).map(login=>({login,displayName:login,live:snapshot.markets.some(m=>m.prediction.channel===login&&m.phase==='open')})),[snapshot.followed,snapshot.markets,q]);
 const results=[...new Map([...local,...remote].map(result=>[result.login,result])).values()].slice(0,6);
 useEffect(()=>{
  setRemote([]);setError('');setCursor(-1);
  if(demo||q.length<2||selected||!open){setSearching(false);return;}
  const abort=new AbortController();setSearching(true);
  const timer=setTimeout(async()=>{try{const response=await fetch(`/api/twitch/search?q=${encodeURIComponent(q)}`,{signal:abort.signal});const data=await response.json();if(!response.ok)throw new Error(data.error||'Twitch did not respond.');if(!abort.signal.aborted)setRemote(data.channels);}catch(e){if(!abort.signal.aborted)setError(e instanceof Error?e.message:'Twitch did not respond.');}finally{if(!abort.signal.aborted)setSearching(false);}},250);
  return()=>{clearTimeout(timer);abort.abort();};
 },[q,demo,selected,open]);
 useEffect(()=>{const close=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[]);
 const choose=(login:string)=>{setSelected(login);setQuery(`@${login}`);setOpen(false);setCursor(-1);input.current?.focus();};
 const show=open&&q.length>0&&!selected;
 return <div ref={root} className="phone-search-wrap"><Glass className="phone-search"><Search size={18} aria-hidden="true"/><input ref={input} role="combobox" aria-label="Search streamers" aria-expanded={show} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={show&&cursor>=0?`${id}-${cursor}`:undefined} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="Search streamers" value={query} onFocus={()=>setOpen(true)} onChange={e=>{setQuery(e.target.value);setSelected('');setOpen(true);}} onKeyDown={e=>{if(e.key==='Escape'){setOpen(false);return;}if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setOpen(true);setCursor(value=>results.length?(value+(e.key==='ArrowDown'?1:-1)+results.length)%results.length:-1);}if(e.key==='Enter'&&show&&results.length){e.preventDefault();choose(results[Math.max(cursor,0)].login);}}}/>{query&&<button type="button" className="phone-icon-button" aria-label="Clear search" onClick={()=>{setQuery('');setSelected('');setOpen(false);input.current?.focus();}}><X size={17}/></button>}</Glass>
 {show&&<div className="phone-search-results"><div role="listbox" id={`${id}-list`} aria-label="Streamers">{results.map((result,index)=><div className="phone-search-row" key={result.login}><button role="option" id={`${id}-${index}`} aria-selected={cursor===index} onClick={()=>choose(result.login)}><span className="streamer-avatar">{result.displayName.slice(0,1).toUpperCase()}</span><span><strong>{result.displayName}</strong><small>@{result.login}</small></span>{snapshot.followed.includes(result.login)&&<Check size={14} aria-label="Following"/>}</button>{!snapshot.followed.includes(result.login)&&<button className="phone-follow" aria-label={`Seguir a ${result.login}`} disabled={!!following} onClick={async()=>{setFollowing(result.login);try{await onFollow(result.login);choose(result.login);}catch(e){setError(e instanceof Error?e.message:'We could not follow them.');}finally{setFollowing('');}}}>{following===result.login?<Loader2 size={16} className="phone-spin"/>:<Plus size={18}/>}</button>}</div>)}</div>{searching&&<p role="status">Searching…</p>}{error&&<p role="status">{error}</p>}{!searching&&!error&&!results.length&&<p role="status">No results</p>}</div>}
 </div>;
}
// Sliding selection adapted from Opaline Glass Tab Bar on 21st.dev; see vendor/opaline/LICENSE.
function FeedTabs({tab,selected,count,onChange}:{tab:'active'|'own';selected:string;count:number;onChange:(tab:'active'|'own')=>void}){
 const ref=useRef<HTMLDivElement>(null),indicator=useActiveIndicator(ref);
 return <div ref={ref} className="phone-feed-tabs" role="group" aria-label="View bets">
  {indicator&&<span className="phone-feed-indicator" aria-hidden="true" style={{left:indicator.left,width:indicator.width}}/>}
  <button type="button" data-state={tab==='active'?'active':undefined} aria-pressed={tab==='active'} onClick={()=>onChange('active')}>{selected?`@${selected}`:'Active'}<span>{count}</span></button>
  <button type="button" data-state={tab==='own'?'active':undefined} aria-pressed={tab==='own'} onClick={()=>onChange('own')}>My plays</button>
 </div>;
}

function Profile({snapshot,demo,onRefresh,chainAccount,asset}:{snapshot:AppSnapshot;demo:boolean;onRefresh:()=>Promise<void>|void;chainAccount:PlotAccount|null;asset:Asset}){
 const account=snapshot.account;const paid=account?.bets.filter(b=>b.claimed).reduce((sum,bet)=>sum+bet.payout,0)??0;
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
 const disconnectTwitch=async()=>{
  setDisconnecting(true);setDisconnectError('');
  try{
   const r=await fetch('/api/twitch/disconnect',{method:'POST',headers:{'content-type':'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`}});
   const data=await r.json().catch(()=>({}));
   if(!r.ok)throw new Error((data as {error?:string}).error??'Could not disconnect Twitch.');
   await onRefresh();
  }catch(e){setDisconnectError((e as Error).message);}finally{setDisconnecting(false);}
 };
 useEffect(()=>{if(demo)return;let active=true;void fetch('/api/google/config').then(r=>r.json()).then((c:{configured:boolean})=>{if(active)setGoogleConfigured(c.configured);}).catch(()=>{if(active)setGoogleConfigured(false);});return()=>{active=false;};},[demo]);
 // Native profile display for every provider combination; a wallet never gates the identity name.
 const identityName=demo?'@plot_user':account?.twitch?.displayName??account?.google?.displayName??(account?.wallet?`${account.wallet.slice(0,4)}…${account.wallet.slice(-4)}`:'Your account');
 return <div className="phone-profile"><div className="phone-profile-identity"><div className="phone-avatar-large"><UserRound size={28}/></div><strong>{identityName}</strong>{!account?.twitch&&<a href="/app?connect=twitch#profile" className="phone-connect">Connect Twitch<ArrowUpRight size={16}/></a>}</div><div className="phone-profile-stats">{(demo?[['Plays',number(account?.bets.length??0)],['Claimed',`${number(paid)} pts`],['Following',number(snapshot.followed.length)]]:[['Plays',chainAccount?number(chainAccount.positions.length):'—'],['Claimed',chainAccount?`${formatAssetAmount(chainAccount.positions.filter(p=>p.claimed&&p.payout!==null).reduce((sum,p)=>sum+BigInt(p.payout!),0n).toString(),asset)} ${asset.symbol}`:'—'],['Following',number(snapshot.followed.length)]]).map(([label,value])=><Glass key={label}><span>{label}</span><strong>{value}</strong></Glass>)}</div><section className="phone-connected" aria-label="Connected accounts"><h2 className="phone-sr-only">Connected accounts</h2>{([["Twitch",account?.twitch?`@${account.twitch.login}`:'Not connected','/app?connect=twitch#profile',<TwitchIcon size={20}/>],["Phantom",account?.wallet?`${account.wallet.slice(0,4)}…${account.wallet.slice(-4)}`:'Not connected','/app?connect=phantom#profile',<PhantomIcon size={20}/>],["Google",account?.google?account.google.email??account.google.displayName:'Not connected',undefined,<GoogleIcon size={20}/>]] as [string,string,string|undefined,React.ReactNode][]).map(([label,status,href,icon])=>{const isGoogle=label==='Google';const unavailable=isGoogle&&googleConfigured===false;const link=isGoogle?(googleConfigured?'/app?connect=google#profile':undefined):href;const connected=status!=='Not connected';return <div key={label} className="phone-connected-row" data-connected={connected?'true':'false'}><span className="phone-connected-icon" aria-hidden="true">{icon}</span><span className="phone-connected-label">{label}</span><small className="phone-connected-status">{unavailable?'No disponible':status}</small>{!connected&&link&&!unavailable&&(label==='Phantom'&&openPhantomMobile?<button type="button" className="phone-connected-action" onClick={()=>startPhantomMobile(account?.id??null)}>Connect</button>:<button type="button" className="phone-connected-action" disabled={!!linking} onClick={()=>void linkProvider(label==='Twitch'?'twitch':label==='Phantom'?'phantom':'google')}>{linking===(label==='Twitch'?'twitch':label==='Phantom'?'phantom':'google')?'Connecting…':'Connect'}</button>)}{connected&&label==='Twitch'&&!demo&&<button type="button" className="phone-connected-action phone-connected-disconnect" disabled={disconnecting} onClick={()=>void disconnectTwitch()}>{disconnecting?'Disconnecting…':'Disconnect'}</button>}{unavailable&&<small className="phone-connected-action" aria-disabled="true">Coming soon</small>}</div>;})}</section>{!demo&&account&&streamerChannel&&<StreamerChannelConfig login={streamerChannel}/>}{!demo&&!streamerChannel&&account?.hasChannelMarketHistory&&account.twitch&&<PlotStreamerManager broadcaster={account.twitch.id} channel={account.twitch.login} readOnly/>}{disconnectError&&<p className="phone-error" role="alert">{disconnectError}</p>}</div>;
}

function OwnBets({snapshot,demo,onClaim,onDetail,theme='ember'}:{snapshot:AppSnapshot;demo:boolean;onClaim:(key:string)=>Promise<void>;onDetail?:(key:string)=>void;theme?:AppTheme}){
 const [busy,setBusy]=useState(''),[error,setError]=useState('');
 const grouped=[...new Set(snapshot.account?.bets.map(b=>b.marketKey)??[])].reverse().map(key=>({key,bets:snapshot.account!.bets.filter(b=>b.marketKey===key),market:snapshot.markets.find(m=>m.key===key)}));
 return <div className="phone-bets">{error&&<p role="alert">{error}</p>}{!grouped.length&&<p className="phone-empty">No bets yet.</p>}{grouped.map(({key,bets,market})=>{
  const stake=bets.reduce((sum,b)=>sum+b.amount,0),payout=bets.reduce((sum,b)=>sum+b.payout,0),pending=bets.filter(b=>!b.claimed).reduce((sum,b)=>sum+b.payout,0),ended=['resolved','void'].includes(bets[0].phase);
  if(ended&&market)return <div key={key} data-position-key={key} className="phone-position phone-position-wrap"><PointsResolution market={market} account={snapshot.account} demo={demo} onClaim={()=>onClaim(key)} onDetail={onDetail?()=>onDetail(key):undefined}/></div>;
  // Same card as the active feed: the option you took stays highlighted in its own colour, with the stake.
  const chosenOutcome=bets[bets.length-1].outcomeId,chosenStake=bets.filter(b=>b.outcomeId===chosenOutcome).reduce((sum,b)=>sum+b.amount,0);
  // Listing view (onDetail present): the same card as the active feed. Detail view (no onDetail):
  // receipt only, because the detail already renders the market card above and must not offer betting twice.
  const withCard=!!onDetail&&!!market;
  return <div key={key} data-position-key={key} className="phone-position phone-position-wrap">
   {withCard&&market?<UserMarketCard market={market} theme={theme} chosenOutcome={chosenOutcome} chosenStake={chosenStake} onDetail={()=>onDetail?.(key)} onChoose={()=>onDetail?.(key)}/>
    :<Glass className="phone-position"><span className="phone-channel">@{bets[0].channel}</span><h2>{bets[0].title}</h2></Glass>}
   <div className="phone-position-receipt">
    {market?.winnerId&&<p className="phone-result">Winner: {market.outcomes.find(o=>o.id===market.winnerId)?.title} · Lost: {market.outcomes.filter(o=>o.id!==market.winnerId).map(o=>o.title).join(', ')}</p>}
    {bets[0].phase==='void'&&<p className="phone-result phone-result-refund">{market?.reason??'Canceled · Refund'}</p>}
    <dl className="phone-receipt"><div><dt>Bet</dt><dd>{number(stake)} pts</dd></div>{ended&&<><div><dt>Total payout</dt><dd>{number(payout)} pts</dd></div><div><dt>Net</dt><dd>{payout-stake>0?'+':''}{number(payout-stake)} pts</dd></div></>}</dl>
    {pending>0&&<Button disabled={!!busy} onClick={async()=>{setBusy(key);setError('');try{await onClaim(key);}catch(e){setError(e instanceof Error?e.message:'We could not claim.');}finally{setBusy('');}}}>{busy===key?'Claiming…':`${demo?'Simulate claim':'Claim'} ${number(pending)} pts`}</Button>}
   </div>
  </div>;})}</div>;
}

export function PhoneApp({theme='ember',demo=false,embedded=false,detailLayout='hybrid',initialMarket='',background}:{theme?:AppTheme;demo?:boolean;embedded?:boolean;detailLayout?:DetailLayout;initialMarket?:string;background?:Backdrop}){
 const [detailKey,setDetailKey]=useState(()=>initialMarket||(embedded?'':new URLSearchParams(location.search).get('market')??''));
 const feedScroll=useRef(0),pushedDetail=useRef(false);
 const openDetail=(key:string)=>{feedScroll.current=content.current?.scrollTop??0;setDetailKey(key);if(!embedded){const url=new URL(location.href);url.searchParams.set('market',key);history.pushState(null,'',url);pushedDetail.current=true;}};
 const closeDetail=()=>{setDetailKey('');if(!embedded){if(pushedDetail.current){pushedDetail.current=false;history.back();}else{const url=new URL(location.href);url.searchParams.delete('market');history.replaceState(null,'',url);}}};
 useEffect(()=>{if(embedded)return;const restore=()=>setDetailKey(new URLSearchParams(location.search).get('market')??'');window.addEventListener('popstate',restore);return()=>window.removeEventListener('popstate',restore);},[embedded]);
 useEffect(()=>{content.current?.scrollTo({top:detailKey?0:feedScroll.current});if(detailKey)content.current?.querySelector<HTMLButtonElement>('.detail-back')?.focus({preventScroll:true});},[detailKey]);
 const {snapshot,setSnapshot,loading,error,refresh}=useSnapshot(demo);const [page,setPage]=useState<'bets'|'profile'|'wallet'>(()=>!demo&&location.hash==='#balance'?'wallet':location.hash==='#profile'?'profile':'bets');const [tab,setTab]=useState<'active'|'own'>(()=>location.hash==='#history'?'own':'active');const requestedChannel=embedded?'':normalize(new URLSearchParams(location.search).get('channel')??'');const initialChannel=/^[a-z0-9_]{1,40}$/.test(requestedChannel)?requestedChannel:(!embedded&&/^[a-z0-9_]{1,40}$/.test(sessionStorage.getItem('plotSharedChannel')??'')?sessionStorage.getItem('plotSharedChannel')!:'');const [query,setQuery]=useState(initialChannel?`@${initialChannel}`:''),[selected,setSelected]=useState(initialChannel),[selection,setSelection]=useState<Selection>(),[message,setMessage]=useState(''),[authError,setAuthError]=useState('');const app=useRef<HTMLDivElement>(null),content=useRef<HTMLDivElement>(null),nav=useRef<HTMLElement>(null);const indicator=useActiveIndicator(nav,'[aria-current="page"]');
 const {config}=useMarketProvider(!demo);
 const asset=config?.asset??plotAsset;
 const [chainAccount,setChainAccount]=useState<PlotAccount|null>(null);
 useEffect(()=>{
  let active=true,timer:ReturnType<typeof setTimeout>;
  const wallet=snapshot.account?.wallet;
  if(demo||!wallet){setChainAccount(null);return;}
  // The viewer's market panel shares its account read with the header.
  if(page==='bets'&&localStorage.getItem('plotLoginMethod')==='crossmint'&&!snapshot.account?.streamerChannels?.length)return;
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
 },[demo,snapshot.account?.wallet,snapshot.account?.streamerChannels?.length,page]);
 const [phantomSignUrl,setPhantomSignUrl]=useState('');
 const isStreamer=!demo&&!!snapshot.account?.streamerChannels?.length;
 useEffect(()=>{if(demo||embedded)return;const params=new URLSearchParams(location.search);if(!params.has('phantom_state'))return;history.replaceState(null,'',`${location.pathname}#profile`);setPage('profile');void finishPhantomMobile(params).then(result=>{if(result==='connected')void refresh();else setPhantomSignUrl(result);}).catch(problem=>setAuthError((problem as Error).message));},[demo,embedded,refresh]);

 useEffect(()=>{if(requestedChannel&&/^[a-z0-9_]{1,40}$/.test(requestedChannel))sessionStorage.setItem('plotSharedChannel',requestedChannel);},[requestedChannel]);
 useEffect(()=>{if(!isStreamer||page!=='bets')return;setDetailKey('');setSelection(undefined);if(!embedded){const url=new URL(location.href);url.searchParams.delete('market');url.hash='markets';history.replaceState(null,'',url);}},[isStreamer,page,embedded]);
 useEffect(()=>{if(!app.current||theme==='ember')return;return enhancePointerGlow(app.current);},[theme]);
 useEffect(()=>{if(embedded)return;const change=()=>{setPage(location.hash==='#balance'?'wallet':location.hash==='#profile'?'profile':'bets');setTab(location.hash==='#history'?'own':'active');};window.addEventListener('hashchange',change);return()=>window.removeEventListener('hashchange',change);},[embedded]);
 const chooseChannel=(channel:string)=>{setSelected(channel);if(!embedded&&!demo){const url=new URL(location.href);if(channel)url.searchParams.set('channel',channel);else url.searchParams.delete('channel');history.replaceState(null,'',url);}};
 const switchTab=(next:'active'|'own')=>{setTab(next);if(!embedded)history.replaceState(null,'',`${location.pathname}${location.search}#${next==='own'?'history':'markets'}`);};
 useEffect(()=>{
  if(demo||embedded)return;const params=new URLSearchParams(location.search);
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
 },[demo,embedded,refresh]);
 const go=(next:'bets'|'profile'|'wallet')=>{setDetailKey('');if(!embedded){const url=new URL(location.href);url.searchParams.delete('market');history.replaceState(null,'',url);}setPage(next);if(next==='bets')setTab('active');setMessage('');content.current?.scrollTo({top:0});if(!embedded)history.replaceState(null,'',`${location.pathname}${location.search}#${next==='bets'?'markets':next==='wallet'?'balance':'profile'}`);};
 const q=normalize(query);const visible=snapshot.markets.filter(m=>['open','locked'].includes(m.phase)&&(selected?m.prediction.channel===selected:q?m.prediction.channel.includes(q):snapshot.followed.includes(m.prediction.channel))).sort((a,b)=>Number(b.canBet)-Number(a.canBet));
 const follow=async(channel:string)=>{if(demo){setSnapshot(old=>({...old,followed:[...new Set([...old.followed,channel])]}));return;}const token=localStorage.getItem('pointsToken')??'';await client.request('/api/channels',{channel},token);await refresh();};
 const followedShared=useRef('');
 useEffect(()=>{if(demo||embedded||!initialChannel||!hasPointsIdentity(snapshot.account)||followedShared.current===initialChannel)return;followedShared.current=initialChannel;void follow(initialChannel).then(()=>{sessionStorage.removeItem('plotSharedChannel');}).catch(problem=>{followedShared.current='';setMessage(`Could not follow @${initialChannel}: ${(problem as Error).message}`);});},[demo,embedded,initialChannel,snapshot.account?.id]);
 const bet=async(market:AppMarket,outcome:string,amount:number,id:string)=>{
  if(demo){setSnapshot(old=>applyDemoBet(old,market,outcome,amount,id));setMessage('Simulated play.');return;}
  throw new Error('Bets require an on-chain PLOT operation.');
 };
 const claim=async(_key:string)=>{if(!demo)throw new Error('Claiming requires an on-chain PLOT operation.');setMessage('Sample claim.');};
 return <div ref={app} className={`phone-app theme-${theme} ${embedded?'phone-embedded':''}`} data-demo={demo?'true':undefined} data-signed-in={demo||hasPointsIdentity(snapshot.account)?'true':'false'}>
  {background&&<AnimatedBackdrop variant={background}/>}
  <LiquidGlass refraction={0} blur={16} tint="var(--nav-surface)" className="phone-nav-shell"><div className="phone-top"><PlotLogo className="phone-brand"/><div className="phone-balance" hidden={!demo&&!hasPointsIdentity(snapshot.account)}>{demo&&<small>Sample</small>}<strong id={!embedded?'own-balance':undefined}>{demo?(snapshot.account?number(snapshot.account.balance):'—'):(chainAccount?.balance!==null&&chainAccount?.balance!==undefined?formatAssetAmount(chainAccount.balance,asset):'—')}<small> {demo?'pts':asset.symbol}</small></strong></div></div><nav ref={nav} className="phone-nav" data-destinations={demo?2:3} aria-label="Sections" hidden={!demo&&!hasPointsIdentity(snapshot.account)}>{indicator&&<span className="phone-nav-indicator" aria-hidden="true" style={{left:indicator.left,width:indicator.width}}/>}{([['bets','My bets',Layers3],...(!demo?[['wallet','Balance',Wallet] as const]:[]),['profile','My profile',UserRound]] as const).map(([value,label,Icon])=><button key={value} type="button" aria-current={page===value?'page':undefined} onClick={()=>go(value)}><Icon size={17}/>{label}</button>)}</nav></LiquidGlass>
  <div ref={content} className={`phone-content ${detailKey&&page==='bets'&&!isStreamer?'phone-content-detail':''}`} role="main" aria-label={page==='wallet'?'Balance':page==='bets'?'Bets':'Profile'}><h1 className="phone-sr-only">{page==='wallet'?'Balance':page==='bets'?'My bets':'My profile'}</h1>{authError&&<p className="phone-error" role="alert">{authError}</p>}{phantomSignUrl&&<a className="phone-connect" href={phantomSignUrl}>Continue in Phantom to sign</a>}
   {!demo&&loading?<div className="phone-loading" role="status"><Loader2 size={20} className="phone-spin"/>Loading…</div>:!demo&&!hasPointsIdentity(snapshot.account)?<AuthGate onSignedIn={async()=>{await refresh();setPage('bets');if(!embedded)history.replaceState(null,'',`${location.pathname}${initialChannel?`?channel=${encodeURIComponent(initialChannel)}`:''}#markets`);}}/>:page==='wallet'?<PlotFundingPanel wallet={snapshot.account?.wallet??null}/>:page==='bets'&&!demo?(isStreamer&&snapshot.account?.twitch?<PlotStreamerManager broadcaster={snapshot.account.twitch.id} channel={snapshot.account.twitch.login}/>:snapshot.account?.wallet?<PlotMarketPanel wallet={snapshot.account.wallet} canBet={!isStreamer} onAccount={setChainAccount}/>:<p role="status">Sign in to see your markets.</p>):page==='bets'&&detailKey?<>{loading?<p role="status">Loading…</p>:snapshot.markets.find(m=>m.key===detailKey)?(()=>{const market=snapshot.markets.find(m=>m.key===detailKey)!;return <MarketDetail market={market} layout={detailLayout} account={snapshot.account} onBack={closeDetail} onChoose={outcome=>setSelection({market,outcome})} receipt={<OwnBets snapshot={{...snapshot,account:snapshot.account?{...snapshot.account,bets:snapshot.account.bets.filter(b=>b.marketKey===detailKey)}:undefined}} demo={demo} onClaim={claim}/>}/>;})():<div className="phone-empty"><p>{error||'Market unavailable.'}</p><button className="detail-back" onClick={closeDetail}>Back to bets</button>{error&&<button className="detail-back" onClick={()=>void refresh()}>Retry</button>}</div>}</>:page==='bets'?<><StreamerSearch snapshot={snapshot} demo={demo} query={query} setQuery={setQuery} selected={selected} setSelected={chooseChannel} onFollow={follow}/><FeedTabs tab={tab} selected={selected} count={visible.length} onChange={switchTab}/>{error&&<div className="phone-error" role="alert">{error}<button onClick={()=>void refresh()}>Retry</button></div>}{message&&<p className="phone-feedback" role="status">{message}</p>}{loading?<div className="phone-loading" role="status"><Loader2 size={20} className="phone-spin"/>Loading…</div>:tab==='active'?<div className="phone-feed">{visible.map(market=><UserMarketCard key={market.key} market={market} theme={theme} onDetail={()=>openDetail(market.key)} chosenOutcome={selection?.market.key===market.key?selection.outcome:snapshot.account?.bets.filter(b=>b.marketKey===market.key).at(-1)?.outcomeId} chosenStake={(snapshot.account?.bets.filter(b=>b.marketKey===market.key&&b.outcomeId===(selection?.market.key===market.key?selection.outcome:snapshot.account?.bets.filter(x=>x.marketKey===market.key).at(-1)?.outcomeId))??[]).reduce((sum,b)=>sum+b.amount,0)} onChoose={setSelection}/>)}{!visible.length&&!error&&<div className="phone-empty"><Search size={24}/><p>{q?'No active bets.':'Find a streamer to get started.'}</p></div>}</div>:<OwnBets snapshot={{...snapshot,account:snapshot.account?{...snapshot.account,bets:snapshot.account.bets.filter(b=>selected?b.channel===selected:q?b.channel.includes(q):true)}:undefined}} demo={demo} onClaim={claim} onDetail={openDetail} theme={theme}/>}</>:<Profile snapshot={snapshot} demo={demo} onRefresh={refresh} chainAccount={chainAccount} asset={asset}/>}
  </div>
  {selection&&(demo||hasPointsIdentity(snapshot.account))&&!isStreamer&&!loading&&<BetSheet selection={selection} account={snapshot.account} demo={demo} theme={theme} onClose={()=>setSelection(undefined)} onBet={bet}/>}
 </div>;
}
function AppOptions(){const initial=new URLSearchParams(location.search).get('theme');const [choice,setChoice]=useState<AppTheme|'all'>(isAppTheme(initial)?initial:'all'),[size,setSize]=useState<'phone'|'wide'>('phone');return <div className="phone-lab"><PreviewHeader/><h1>Choose how it looks.</h1><div className="phone-lab-controls"><div role="group" aria-label="Design">{(['all',...appThemes.map(t=>t.id)] as const).map(value=><button key={value} aria-pressed={choice===value} onClick={()=>{setChoice(value);const url=new URL(location.href);if(value==='all')url.searchParams.delete('theme');else url.searchParams.set('theme',value);history.replaceState(null,'',url);}}>{value==='all'?'All three':appThemes.find(t=>t.id===value)?.name}</button>)}</div><div role="group" aria-label="Width"><button aria-pressed={size==='phone'} onClick={()=>setSize('phone')}>Phone</button><button aria-pressed={size==='wide'} onClick={()=>setSize('wide')}>700 px</button></div></div><div className={`phone-comparison ${size==='wide'?'phone-comparison-wide':''} ${choice!=='all'?'phone-comparison-single':''}`}>{appThemes.filter(t=>choice==='all'||t.id===choice).map(theme=><section key={theme.id} aria-labelledby={`theme-${theme.id}`}><div className="phone-theme-description"><h2 id={`theme-${theme.id}`}>{theme.name}</h2><p>{theme.description}</p></div><div className="phone-preview-frame"><PhoneApp theme={theme.id} demo embedded/></div><a href={`/mobile-preview.html?theme=${theme.id}`}>Open full screen<ArrowUpRight size={14}/></a></section>)}</div><footer><span>Sample data · No transactions</span><div><a href="https://21st.dev/@ayushmxxn/components/tubelight-navbar" target="_blank" rel="noreferrer">Tubelight Navbar</a><a href="https://21st.dev/@deepraj21/components/glass-tab-bar" target="_blank" rel="noreferrer">Opaline / Liquid Glass</a><a href="https://21st.dev/@johuniq/components/liquid-metal-button" target="_blank" rel="noreferrer">Liquid Metal Button</a></div></footer></div>;}
function DetailOptions(){
 const [choice,setChoice]=useState<DetailLayout|'all'>('all'),[wide,setWide]=useState(false);
 return <div className="phone-lab"><PreviewHeader/><h1>One market, three ways to see it.</h1><div className="phone-lab-controls"><div role="group" aria-label="Details">{[{id:'all',name:'All three'},...detailLayouts].map(option=><button key={option.id} aria-pressed={choice===option.id} onClick={()=>setChoice(option.id as DetailLayout|'all')}>{option.name}</button>)}</div><div role="group" aria-label="Width"><button aria-pressed={!wide} onClick={()=>setWide(false)}>Phone</button><button aria-pressed={wide} onClick={()=>setWide(true)}>700 px</button></div></div><div className={`phone-comparison ${wide?'phone-comparison-wide':''} ${choice!=='all'?'phone-comparison-single':''}`}>{detailLayouts.filter(layout=>choice==='all'||layout.id===choice).map(layout=><section key={layout.id} aria-label={layout.name}><div className="phone-theme-description"><h2>{layout.name}</h2><p>{layout.description}</p></div><div className="phone-preview-frame"><PhoneApp demo embedded detailLayout={layout.id} initialMarket="demo-2"/></div><a href={`/market-detail-preview.html?layout=${layout.id}&market=demo-2`}>Open full screen<ArrowUpRight size={14}/></a></section>)}</div><footer>Sample data · You can simulate bets on each option, no transactions.</footer></div>;
}
function BackgroundOptions(){
 const [choice,setChoice]=useState<Backdrop|'all'>('all'),[wide,setWide]=useState(false);
 return <div className="phone-lab"><PreviewHeader/><h1>Four backgrounds for Plot.</h1><div className="phone-lab-controls"><div role="group" aria-label="Background">{[{id:'all',name:'All four'},...backdropOptions].map(option=><button key={option.id} aria-pressed={choice===option.id} onClick={()=>setChoice(option.id as Backdrop|'all')}>{option.name}</button>)}</div><div role="group" aria-label="Width"><button aria-pressed={!wide} onClick={()=>setWide(false)}>Phone</button><button aria-pressed={wide} onClick={()=>setWide(true)}>700 px</button></div></div><div className={`phone-comparison background-comparison ${wide?'phone-comparison-wide':''} ${choice!=='all'?'phone-comparison-single':''}`}>{backdropOptions.filter(option=>choice==='all'||option.id===choice).map(option=><section key={option.id} aria-label={option.name}><div className="phone-theme-description"><h2>{option.name}</h2><p>{option.description}</p></div><div className="phone-preview-frame"><PhoneApp demo embedded background={option.id}/></div><a href={`/mobile-preview.html?background=${option.id}`}>Open full screen<ArrowUpRight size={14}/></a><a className="background-source" href={option.source} target="_blank" rel="noreferrer">21st.dev reference<ArrowUpRight size={14}/></a></section>)}</div><footer>Sample data · No transactions. Animations stop with reduced motion.</footer></div>;
}
export function PhonePage(){
const params=new URLSearchParams(location.search),theme=params.get('theme');
const mode=document.body.dataset.mode;
return mode==='backgrounds'?<BackgroundOptions/>:mode==='details'?<DetailOptions/>:mode==='options'?<AppOptions/>:<ManagedWalletProvider><PhoneApp theme={isAppTheme(theme)?theme:'ember'} demo={mode==='demo'} background={mode==='demo'?(isBackdrop(params.get('background'))?params.get('background') as Backdrop:'sparks'):undefined} detailLayout={mode==='demo'&&isDetailLayout(params.get('layout'))?params.get('layout') as DetailLayout:'hybrid'}/></ManagedWalletProvider>;
}
