import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {AccountProfile} from '../identity.js';
import type {TwitchGame} from '../twitch-stream.js';
import type {Database} from './database.js';
import {TwitchProjection} from './plot/twitch.js';

export const createMarketInput = z.object({
 title: z.string().trim().min(1).max(140),
 options: z.array(z.string().trim().min(1).max(60)).length(2),
 durationSeconds: z.number().int().min(30).max(86400),
 intentId: z.string().min(8).max(120),
 // The option viewers can back with a bounty. Omitted: none.
 backedOption: z.union([z.literal(0),z.literal(1)]).optional(),
}).strict();

type MarketOwner={id:string;wallet:string;twitch:{id:string;login:string;displayName:string}};
type MarketInput=z.infer<typeof createMarketInput>;

export function registerMarket(database:Database,actor:AccountProfile,input:MarketInput,now=Date.now(),providerId='solana-devnet',game:TwitchGame|null=null){
 if(!actor.isStreamer||!actor.wallet||!actor.twitch)throw new Error('A streamer account linked to Twitch and a wallet is required');
 return reserveMarket(database,{id:actor.id,wallet:actor.wallet,twitch:actor.twitch},input,now,false,providerId,game);
}

export function registerOperatorMarket(database:Database,twitch:MarketOwner['twitch'],wallet:string,input:MarketInput,now:number,providerId:string,game:TwitchGame|null=null){
 if(!/^\d{1,40}$/.test(twitch.id))throw new Error('Invalid Twitch broadcaster');
 return reserveMarket(database,{id:`twitch:${twitch.id}`,wallet,twitch},input,now,true,providerId,game);
}

async function reserveMarket(database:Database,owner:MarketOwner,input:MarketInput,now:number,operatorManaged:boolean,providerId:string,game:TwitchGame|null){
 const {id:broadcaster}=owner.twitch;
 const prediction='plot-'+createHash('sha256').update(JSON.stringify([owner.id,input.intentId])).digest('hex');
 const outcomes=input.options.map((_,index)=>String(index));
 const labels=Object.fromEntries(outcomes.map((outcome,index)=>[outcome,input.options[index]]));
 return database.transaction(async client=>{
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([database.namespace,broadcaster,prediction])]);
  const {rows}=await client.query<{closes_at:Date;timeout_at:Date}>('SELECT closes_at,timeout_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[database.namespace,broadcaster,prediction]);
  const close=rows[0]?.closes_at??new Date(now+input.durationSeconds*1000);
  const timeout=rows[0]?.timeout_at??new Date(close.getTime()+86400000);
  await new TwitchProjection(database.pool,database.namespace,providerId,client).register(owner,{
   broadcaster,prediction,outcomes,labels,operatorManaged,game,title:input.title,closesAt:close.toISOString(),timeoutAt:timeout.toISOString(),
   backedOutcome:input.backedOption===undefined?null:String(input.backedOption),
  });
  return prediction;
 });
}
