import {useMarketProvider} from './use-market-provider.js';
import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {channelFromPath,drawQr} from './streamer-page.js';
import {type PlotReadMarket,plotChannelMatches} from '../plot/plot-read-client.js';
import {subscribeMarkets} from './lib/subscribe-markets.js';
import {PlotMarketCard} from './components/plot-market-card.js';
import {MarketSkeletons} from './components/list-state.js';
import {PlotLogo} from './components/plot.js';
import {OverlayTicker} from './overlay-ticker.js';
function StreamerView(){
 const {config}=useMarketProvider();
 const qr=useRef<HTMLCanvasElement>(null);
 const channel=channelFromPath(location.pathname),[markets,setMarkets]=useState<PlotReadMarket[]>([]),[error,setError]=useState(''),[loaded,setLoaded]=useState(false);
 // The live stream while the overlay is visible, polling if it fails; a hidden tab asks nothing.
 useEffect(()=>{if(!channel)return;let active=true;const stop=subscribeMarkets(result=>{if(active){setMarkets(result.filter(market=>plotChannelMatches(market,channel.login)));setError('');setLoaded(true);}},{onError:()=>{if(active){setError('Could not load predictions.');setLoaded(true);}}});return()=>{active=false;stop();};},[channel?.login]);
 useEffect(()=>{if(channel&&qr.current)void drawQr(qr.current,`${location.origin}/app?channel=${encodeURIComponent(channel.login)}#markets`);},[channel?.login]);
 if(!channel)return <main className="phone-main"><h1>Channel unavailable</h1><a href="/app">Open Plot</a></main>;
 const tradingOn=(config as {trading?:boolean}|undefined)?.trading===true;
 return <div className="phone-app theme-ember"><header className="phone-top"><PlotLogo/><h1>@{channel.login}</h1></header><main className="phone-main">{channel.view==='overlay'&&<OverlayTicker login={channel.login} enabled={tradingOn} markets={markets}/>}<h2>Predictions</h2>{channel.view==='overlay'&&<div className="streamer-qr"><canvas ref={qr} style={{width:160,height:160}}/><p>Scan the QR to predict</p></div>}{error&&<p role="alert">{error}</p>}{!loaded&&<MarketSkeletons>Loading predictions…</MarketSkeletons>}<div className="phone-feed">{markets.map(market=><PlotMarketCard key={market.id} market={market} asset={config?.asset} enabled={false} tradingContext={tradingOn} onChoose={()=>{}}/>)}</div>{loaded&&!markets.length&&!error&&<p>No predictions yet.</p>}<a className="phone-connect" href={`/app?channel=${encodeURIComponent(channel.login)}#markets`}>Open Plot to participate</a></main></div>;
}
createRoot(document.getElementById('streamer-root')!).render(<StreamerView/>);
