import {readFileSync} from 'node:fs';
import {CoinGeckoClient} from '../../src/coingecko/client.js';
import {coingeckoConfig} from '../../src/coingecko/config.js';
import type {TradingSources} from '../../src/cloud/trading-channels.js';

export const SOL_MINT='So11111111111111111111111111111111111111112';
export const ORCA_SOL_USDC='Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const KEY='CG-test-secret-key-0123456789abcdef0123456789';
const fixture=(name:string)=>JSON.parse(readFileSync(new URL(`./coingecko/${name}.json`,import.meta.url),'utf8'));

/**
 * CoinGecko over a fake fetch that answers from the recorded fixtures; nothing reaches the network.
 * `spam` leaves SOL with only its fake MONERO / SOL pools. `key: ''` behaves as an unset key.
 */
export function fixtureCoinGecko(options:{key?:string;spam?:boolean}={}){
 const calls:URL[]=[];
 const fetchImpl=(async(input:string|URL|Request)=>{
  const url=new URL(String(input));calls.push(url);
  const path=url.pathname.replace('/api/v3','');
  const body=path==='/search'?fixture('search')
   :path==='/coins/markets'?fixture('coins-markets').filter((coin:{id:string})=>url.searchParams.get('ids')!.split(',').includes(coin.id))
   :path==='/onchain/search/pools'?fixture('onchain-search-pools')
   :path===`/onchain/networks/solana/tokens/${SOL_MINT}`?fixture('onchain-token')
   :path===`/onchain/networks/solana/tokens/${SOL_MINT}/pools`?(()=>{
    const pools=fixture('onchain-token-pools');
    if(options.spam)pools.data=pools.data.filter((pool:{attributes:{address:string}})=>pool.attributes.address!==ORCA_SOL_USDC);
    return pools;
   })()
   :undefined;
  return body===undefined?new Response(JSON.stringify({error:'not found'}),{status:404}):new Response(JSON.stringify(body),{status:200});
 }) as typeof fetch;
 const client=new CoinGeckoClient({config:coingeckoConfig({COINGECKO_API_KEY:options.key??KEY,COINGECKO_API_PLAN:'demo',COINGECKO_RPM:'100'}),fetch:fetchImpl});
 return {client,calls};
}

/** Twitch: "other_streamer" is account 456, every other login is 123 ("Streamer"). */
export const fixtureTwitchStream:TradingSources['stream']={info:async login=>({login,id:login==='other_streamer'?'456':'123',displayName:login==='other_streamer'?'Other':'Streamer',live:false})};

export function fixtureTradingSources(options:{key?:string;spam?:boolean}={}){
 const {client,calls}=fixtureCoinGecko(options);
 return {sources:{coingecko:client,stream:fixtureTwitchStream} satisfies TradingSources,calls};
}
