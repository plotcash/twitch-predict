import {PlotHttpReadClient,parsePlotMarkets,type PlotReadMarket} from '../../plot/plot-read-client.js';
import {poll} from './poll.js';

export type EventSourceLike={readyState:number;addEventListener(type:'markets'|'error',listener:(event:MessageEvent)=>void):void;close():void};
/** `EventSource.CLOSED`: the server refused the stream (a 429, another status or content type) and the browser will not retry. */
const CLOSED=2;
const POLL_MS=10_000;
/** While polling, how long until the stream is tried again: the hub's `Retry-After` for a 429, which EventSource does not expose. */
const RETRY_MS=30_000;

/**
 * Keeps the market feed current: the live stream while the tab is visible, or polling every 10 s if the stream sends nothing
 * within `firstEventMs`, is refused, or fails 3 times in a row. While polling it tries the stream again every 30 s, polling
 * on meanwhile; the first valid event stops the polling, and a failed retry leaves it as it was. A hidden tab neither streams
 * nor polls; showing it starts over with the stream. Errors are never shown: the caller only gets markets, and `onError` only
 * hears of a failed poll. Returns the function that stops everything.
 */
export function subscribeMarkets(
 onMarkets:(markets:PlotReadMarket[])=>void,
 o:{base?:string;query?:string;fetchMarkets?:()=>Promise<PlotReadMarket[]>;eventSource?:(url:string)=>EventSourceLike;firstEventMs?:number;onError?:()=>void}={},
):()=>void{
 const base=o.base??location.origin,query=o.query??'',firstEventMs=o.firstEventMs??5000;
 const fetchMarkets=o.fetchMarkets??(()=>query?fetch(`${base}/api/plot/v1/markets${query}`,{headers:{accept:'application/json'}}).then(async response=>{if(!response.ok)throw new Error('Could not load PLOT markets.');return parsePlotMarkets(await response.json());}):new PlotHttpReadClient(base).markets());
 const eventSource=o.eventSource??(url=>new EventSource(url) as EventSourceLike);
 let stopped=false,source:EventSourceLike|null=null,waiting:ReturnType<typeof setTimeout>|undefined,retry:ReturnType<typeof setTimeout>|undefined,stopPolling:(()=>void)|null=null;
 const closeStream=()=>{clearTimeout(waiting);waiting=undefined;source?.close();source=null;};
 const closePolling=()=>{clearTimeout(retry);retry=undefined;stopPolling?.();stopPolling=null;};
 const close=()=>{closeStream();closePolling();};
 // The stream failed: poll, unless it already does, and try the stream again later.
 const fallBack=()=>{
  closeStream();
  stopPolling??=poll(async()=>{try{onMarkets(await fetchMarkets());}catch(error){o.onError?.();throw error;}},()=>POLL_MS);
  clearTimeout(retry);
  retry=setTimeout(()=>{retry=undefined;connect();},RETRY_MS);
 };
 const connect=()=>{
  if(stopped||document.hidden)return;
  const current=eventSource(`${base}/api/plot/v1/markets/stream${query}`);
  source=current;
  let errors=0;
  waiting=setTimeout(fallBack,firstEventMs);
  current.addEventListener('markets',event=>{
   if(source!==current)return;
   let markets:PlotReadMarket[];
   try{markets=parsePlotMarkets(JSON.parse(String(event.data)));}catch{return;}
   clearTimeout(waiting);waiting=undefined;errors=0;
   closePolling();
   onMarkets(markets);
  });
  current.addEventListener('error',()=>{
   if(source!==current)return;
   if(current.readyState===CLOSED||++errors>=3)fallBack();
  });
 };
 const open=()=>{close();connect();};
 const visibility=()=>{if(document.hidden)close();else open();};
 document.addEventListener('visibilitychange',visibility);
 open();
 return()=>{stopped=true;document.removeEventListener('visibilitychange',visibility);close();};
}
