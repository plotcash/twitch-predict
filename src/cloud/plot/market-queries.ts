import type {Pool} from 'pg';
import type {MarketReference} from '../../markets/provider.js';
import {twitchMarketHash,twitchOutcomeHash} from './identity.js';
import type {MarketBinding} from './solana.js';

export const PLOT_PROVIDER_ID='solana-devnet';
const bindingOf=(broadcaster:string,prediction:string,outcomes:string[]):MarketBinding=>({identity:twitchMarketHash(broadcaster,prediction),optionHashes:Object.fromEntries(outcomes.map(id=>[id,twitchOutcomeHash(broadcaster,prediction,id)]))});
/** The SQL that finds PLOT markets of a namespace: by name, by on-chain identity (indexed, migration 027). */
export function plotMarketQueries(pool:Pool,namespace:string){
 return {
  async binding(broadcaster:string,prediction:string):Promise<MarketBinding>{
   const {rows}=await pool.query<{outcomes:string[]}>('SELECT outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[namespace,broadcaster,prediction]);
   if(!rows.length)throw new Error('Unknown market');
   return bindingOf(broadcaster,prediction,rows[0].outcomes);
  },
  /** Markets of this namespace and provider by on-chain identity (hex), newest first. */
  async markets(identities:string[]):Promise<{broadcaster:string;prediction:string;binding:MarketBinding}[]>{
   const {rows}=await pool.query<{broadcaster:string;prediction:string;outcomes:string[]}>(
    'SELECT broadcaster,prediction,outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2 AND market_identity=ANY($3::text[]) ORDER BY created_at DESC NULLS LAST,broadcaster,prediction',
    [namespace,PLOT_PROVIDER_ID,identities]);
   return rows.map(row=>({broadcaster:row.broadcaster,prediction:row.prediction,binding:bindingOf(row.broadcaster,row.prediction,row.outcomes)}));
  },
  /** The market with this on-chain identity, re-checked against its hash; null if there is none. */
  async byIdentity(identity:string):Promise<MarketReference|null>{
   const {rows}=await pool.query<MarketReference>('SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND market_identity=$2 LIMIT 1',[namespace,identity]);
   const market=rows[0];
   return market&&twitchMarketHash(market.broadcaster,market.prediction)===identity?{broadcaster:market.broadcaster,prediction:market.prediction}:null;
  },
 };
}
export type PlotMarketQueries=ReturnType<typeof plotMarketQueries>;
/** authorizeMarket for the sponsor builder: one indexed row, then the on-chain check of today. */
export function authorizePlotMarket(queries:PlotMarketQueries,marketView:(broadcaster:string,prediction:string)=>Promise<unknown>){
 return async(_userId:string,identity:Buffer)=>{
  const market=await queries.byIdentity(identity.toString('hex'));if(!market)return false;
  try{await marketView(market.broadcaster,market.prediction);return true;}catch{return false;}
 };
}
