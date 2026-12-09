import {readFileSync} from 'node:fs';
import {CoinGeckoClient} from '../../src/coingecko/client.js';
import {coingeckoConfig} from '../../src/coingecko/config.js';
import type {TradingSources} from '../../src/cloud/trading-channels.js';

export const SOL_MINT='So11111111111111111111111111111111111111112';
export const ORCA_SOL_USDC='Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const KEY='CG-test-secret-key-0123456789abcdef0123456789';
const fixture=(name:string)=>JSON.parse(readFileSync(new URL(`./coingecko/${name}.json`,import.meta.url),'utf8'));

const FIVE_MINUTES=300;
/** A made-up day of SOL prices (the recorded series has 12 points): a slow wave plus a jolt every 7th point, one point per 5 minutes up to `endSec`. */
const syntheticSeries=(endSec:number,count:number)=>Array.from({length:count},(_,index)=>{
 const step=count-1-index,at=(Math.floor(endSec/FIVE_MINUTES)-step)*FIVE_MINUTES;
 return [at,59.5+0.9*Math.sin(at/FIVE_MINUTES/11)+(at/FIVE_MINUTES%7===0?0.35:0)] as const;
});

/**
 * CoinGecko over a fake fetch that answers from the recorded fixtures; nothing reaches the network.
 * `spam` leaves SOL with only its fake MONERO / SOL pools. `key: ''` behaves as an unset key.
 */
export function fixtureCoinGecko(options:{key?:string;spam?:boolean}={}){
 const calls:URL[]=[];
 /** `down` answers every call with a 500; `noInfo` only the token info (as GeckoTerminal does for tokens it has not analysed). */
 const control={down:false,noInfo:false};
 const fetchImpl=(async(input:string|URL|Request)=>{
  const url=new URL(String(input));calls.push(url);
  const path=url.pathname.replace('/api/v3','');
  if(control.down||(control.noInfo&&path.endsWith('/info')))return new Response(JSON.stringify({error:'down'}),{status:500});
  const nowSec=Math.floor(Date.now()/1000);
  const body=path==='/search'?fixture('search')
   :path==='/coins/markets'?fixture('coins-markets').filter((coin:{id:string})=>url.searchParams.get('ids')!.split(',').includes(coin.id))
   :path==='/onchain/search/pools'?fixture('onchain-search-pools')
   :path===`/onchain/networks/solana/tokens/${SOL_MINT}`?fixture('onchain-token')
   :path===`/onchain/networks/solana/tokens/${SOL_MINT}/pools`?(()=>{
    const pools=fixture('onchain-token-pools');
    if(options.spam)pools.data=pools.data.filter((pool:{attributes:{address:string}})=>pool.attributes.address!==ORCA_SOL_USDC);
    return pools;
   })()
   :path==='/coins/solana/market_chart/range'?{prices:syntheticSeries(Number(url.searchParams.get('to')),288).map(([at,price])=>[at*1000,price])}
   :path===`/onchain/networks/solana/tokens/${SOL_MINT}/info`?fixture('onchain-token-info')
   :path===`/onchain/networks/solana/pools/${ORCA_SOL_USDC}/ohlcv/minute`?{data:{attributes:{ohlcv_list:syntheticSeries(nowSec,288).reverse().map(([at,price])=>[at,price,price+.05,price-.05,price,1000])}}}
   :undefined;
  return body===undefined?new Response(JSON.stringify({error:'not found'}),{status:404}):new Response(JSON.stringify(body),{status:200});
 }) as typeof fetch;
 const client=new CoinGeckoClient({config:coingeckoConfig({COINGECKO_API_KEY:options.key??KEY,COINGECKO_API_PLAN:'demo',COINGECKO_RPM:'100'}),fetch:fetchImpl});
 return {client,calls,control};
}

/** Twitch: "other_streamer" is account 456, every other login is 123 ("Streamer"). */
export const fixtureTwitchStream:TradingSources['stream']={info:async login=>({login,id:login==='other_streamer'?'456':'123',displayName:login==='other_streamer'?'Other':'Streamer',live:false})};

export function fixtureTradingSources(options:{key?:string;spam?:boolean}={}){
 const {client,calls,control}=fixtureCoinGecko(options);
 return {sources:{coingecko:client,stream:fixtureTwitchStream} satisfies TradingSources,calls,control};
}
