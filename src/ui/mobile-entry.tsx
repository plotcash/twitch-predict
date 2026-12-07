import type {PlotStartup,StartupRead} from './lib/startup-types.js';

// No value imports: this file stays tiny so its requests leave before the app code downloads.
// The app reads the responses back through lib/startup-prefetch.ts (globalThis.plotStartup).
const token=(()=>{try{return localStorage.getItem('pointsToken');}catch{return null;}})();
const feed=!['#profile','#balance'].includes(location.hash);
const crossmintSession=document.cookie.split(';').some(cookie=>cookie.trim().startsWith('crossmint-refresh-token'));
const read=(path:string,bearer:string|null):StartupRead=>({path,token:bearer,response:fetch(path,{headers:{accept:'application/json',...(bearer?{Authorization:`Bearer ${bearer}`}:{})}})});
const managed=read('/api/managed-wallet/config',null);
const reads:StartupRead[]=[managed,read('/api/plot/v1/config',null)];
if(token)reads.push(read('/api/account/me',token));
if(token&&feed)reads.push(read('/api/plot/v1/markets',null));
const startup:PlotStartup={reads,crossmintSession};
globalThis.plotStartup=startup;
// Hint for the login's LCP element (the mascot); signed-in viewers land on the feed instead.
// The stylesheet asks for the published (hashed) name, so the hint must too: the page declares it in <meta name="plot-assets"> (read inline, brand.ts would pull code in).
if(!token){
  const mascot='/brand/mascot-watching.webp';
  const published=(()=>{try{return JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="plot-assets"]')?.content||'{}') as Record<string,string>;}catch{return {} as Record<string,string>;}})();
  new Image().src=published[mascot]??mascot;
}
// Restoring a Crossmint session needs the SDK, but only when the server enables it: no valid `ck_` key, no chunk.
// `clone()` leaves the response whole for the app, which reads it once through startupFetch.
if(crossmintSession)void managed.response.then(response=>response.ok?response.clone().json() as Promise<{clientApiKey?:unknown}|null>:null).then(config=>typeof config?.clientApiKey==='string'&&config.clientApiKey.startsWith('ck_')?import('./crossmint-runtime.js'):undefined).catch(()=>{});
if(token&&feed)void import('./plot-market-panel.js').catch(()=>{});
void import('./mobile-main.js');
