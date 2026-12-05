import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {cloudConfig} from './config.js';
import {Database} from './database.js';
import {CloudTwitchBot} from './twitch-bot.js';
import {HelixPredictionSource,ensurePredictionSubscriptions} from './plot/twitch-adapter.js';
import {TwitchProjection,payFinishedMarkets,reconcileTwitchMarkets} from './plot/twitch.js';
import {analyticsFromEnv,marketFact} from './analytics.js';
import {createMarketProviders} from '../markets/factory.js';
import {readMarkets} from '../markets/read.js';
import {BYTE_PROVIDER_ID} from '../markets/byte/program.js';
import {LolCreation,lolMarketWallet} from './lol-creation.js';
import {LolResolution} from './lol-resolution.js';
const config=cloudConfig(),database=new Database(config.database,config.namespace,{directUrl:config.directDatabase}),owner=randomUUID(),analytics=analyticsFromEnv();
await database.migrate();
// Analytics too: the bounty worker reports `incentive_rejected` for registrations Byte refuses on a retry.
const providers=await createMarketProviders(database,process.env,analytics),projection=new TwitchProjection(database.pool,database.namespace);
const bot=new CloudTwitchBot(database,{clientId:process.env.TWITCH_CLIENT_ID??'',clientSecret:process.env.TWITCH_CLIENT_SECRET??'',origin:config.origin});
let stopping=false,lastSubscriptionCheck=0;
process.on('SIGTERM',()=>{stopping=true;});process.on('SIGINT',()=>{stopping=true;});
async function loop(name:string,work:(canRun:()=>Promise<boolean>)=>Promise<void>){
 while(!stopping){
  let lost=false;
  try{if(await database.lease(name,owner,30)){
   const renew=setInterval(()=>{void database.lease(name,owner,30).then(ok=>{if(!ok)lost=true;}).catch(()=>{lost=true;});},8000);
   try{await work(async()=>!stopping&&!lost&&await database.ownsLease(name,owner));}finally{clearInterval(renew);}
  }}catch{console.error(`${name} cycle unavailable; retrying`);}
  if(!stopping)await delay(5000);
 }
 await database.release(name,owner).catch(()=>{});
}
const lol=process.env.PLOT_LOL_CREATION_ENABLED==='true'?new LolCreation(database,undefined,undefined,lolMarketWallet(process.env),providers.current.config.id,analytics):undefined;
const lolResolution=new LolResolution(database);
// Registers verified Byte bounties with Byte; only when the operator enabled them (PLOT_BYTE_INCENTIVES).
const byte=(()=>{try{return providers.get(BYTE_PROVIDER_ID);}catch{return null;}})();
await Promise.all([
 ...(lol?[loop('lol-creation-worker',canRun=>lol.tick(canRun))]:[]),
 // Its own loop: paying a large market never delays closing or resolving another.
 loop('payout-worker',canRun=>payFinishedMarkets(database.pool,database.namespace,id=>providers.get(id).lifecycle,canRun,undefined,(market,attempts)=>analytics.fact('market_paid_out',{...marketFact(market),attempts},{operation:`${market.broadcaster}:${market.prediction}`}))),
 loop('lol-resolution-worker',canRun=>lolResolution.tick(canRun)),
 ...(byte?.incentives?[loop('byte-incentive-worker',canRun=>byte.incentives!.registerPending(canRun))]:[]),
 loop('twitch-chat-worker',canRun=>bot.sync(async channel=>{
  const markets=await readMarkets(database,providers,channel);
  return markets.filter(market=>market.chainStatus==='open'&&Date.parse(market.closesAt)>Date.now()).map(market=>({id:market.id,title:market.title??'Prediction'}));
 },canRun)),
 loop('twitch-worker',async canRun=>{
  let error:string|null=null;
  if(process.env.PLOT_ONCHAIN_TWITCH_ENABLED==='true'&&await canRun())try{
   if(process.env.PLOT_TWITCH_EVENTSUB_REGISTER==='true'&&Date.now()-lastSubscriptionCheck>=300000){await ensurePredictionSubscriptions({clientId:process.env.TWITCH_CLIENT_ID??'',clientSecret:process.env.TWITCH_CLIENT_SECRET??'',userToken:process.env.PLOT_TWITCH_USER_TOKEN??'',secret:process.env.PLOT_TWITCH_EVENTSUB_SECRET??'',callback:`${config.origin}/api/plot/v1/twitch/eventsub`});lastSubscriptionCheck=Date.now();}
   const source=new HelixPredictionSource(database.pool,database.namespace,process.env.TWITCH_CLIENT_ID??'',process.env.PLOT_TWITCH_USER_TOKEN??'');
   for(const event of await source.poll()){if(!await canRun())break;await projection.ingest(event);}
  }catch{error='Twitch verification unavailable';}
  if(await canRun())try{await reconcileTwitchMarkets(database.pool,database.namespace,id=>providers.get(id).lifecycle,Date.now(),canRun,(market,result)=>analytics.fact('market_settled',{...marketFact(market),result},{operation:`${market.broadcaster}:${market.prediction}`}));}catch{error='Market reconciliation unavailable';}
  if(await canRun())await database.workerStatus(error);
 }),
]);
await Promise.all([database.close(),providers.close(),analytics.close()]);
