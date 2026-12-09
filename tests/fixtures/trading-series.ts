import {CoinGeckoClient} from '../../src/coingecko/client.js';
import {coingeckoConfig} from '../../src/coingecko/config.js';

const KEY='CG-test-secret-key-0123456789abcdef0123456789';
export const MINUTE=60_000,FIVE=300_000;
type SeriesOptions={clock:()=>number;price:(at:number)=>number;volume?:(at:number)=>number;delayMs?:number;missing?:Set<number>;fail?:()=>Response|undefined;plan?:'demo'|'public'};

/**
 * A CoinGecko client over a fake fetch that serves generated history: `price(at)` for every 5-minute
 * point of a coin and every candle of a pool (`volume(at)` for the candle volume). Points show up
 * `delayMs` after their timestamp on the fake `clock`, and `missing` timestamps are never served,
 * like a minute without swaps. `fail` answers a call instead (a 500, a 429) when it returns a response, and
 * `plan: 'public'` uses the keyless plan. Nothing reaches the network.
 */
export function seriesCoinGecko(options:SeriesOptions){
 const {fetchImpl,calls}=seriesFetch(options);
 const client=new CoinGeckoClient({config:coingeckoConfig({COINGECKO_API_KEY:KEY,COINGECKO_API_PLAN:options.plan??'demo',COINGECKO_RPM:'1000'}),fetch:fetchImpl,ttlMs:0,serverErrorBackoffMs:0});
 return {client,calls,key:KEY};
}

/** The fake CoinGecko API behind `seriesCoinGecko`, as a fetch function an HTTP stub can serve. */
export function seriesFetch(options:SeriesOptions){
 const calls:URL[]=[];
 const delay=options.delayMs??2*MINUTE;
 const visible=(at:number)=>at<=options.clock()-delay&&!options.missing?.has(at);
 const fetchImpl=(async(input:string|URL|Request)=>{
  const url=new URL(String(input));calls.push(url);
  const failure=options.fail?.();
  if(failure)return failure;
  const chart=url.pathname.match(/\/coins\/([^/]+)\/market_chart\/range$/);
  if(chart){
   const from=Number(url.searchParams.get('from'))*1000,to=Number(url.searchParams.get('to'))*1000;
   const prices=[];
   for(let at=Math.ceil(from/FIVE)*FIVE;at<=to;at+=FIVE)if(visible(at))prices.push([at,options.price(at)]);
   return Response.json({prices,market_caps:[],total_volumes:[]});
  }
  if(/\/ohlcv\/minute$/.test(url.pathname)){
   const step=Number(url.searchParams.get('aggregate'))*MINUTE,limit=Number(url.searchParams.get('limit')??100);
   const before=Number(url.searchParams.get('before_timestamp')??Math.floor(options.clock()/1000))*1000;
   const list=[],top=Math.ceil(before/step)*step-step;
   // Candles start before before_timestamp, newest first. A candle is served once its end has passed the delay; its close is the price at its end.
   for(let i=0;i<limit+60&&list.length<limit;i++){
    const start=top-i*step;
    if(!visible(start+step))continue;
    list.push([start/1000,options.price(start),options.price(start+step)*1.001,options.price(start)*0.999,options.price(start+step),options.volume?.(start+step)??1000]);
   }
   return Response.json({data:{attributes:{ohlcv_list:list}}});
  }
  return Response.json({error:'not found'},{status:404});
 }) as typeof fetch;
 return {fetchImpl,calls};
}
