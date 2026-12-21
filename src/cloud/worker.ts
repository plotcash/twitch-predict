import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {cloudConfig} from './config.js';
import {Database} from './database.js';
import {CloudTwitchBot} from './twitch-bot.js';
import {HelixPredictionSource,ensurePredictionSubscriptions} from './plot/twitch-adapter.js';
import {TwitchProjection,payFinishedMarkets,reconcileTwitchMarkets,sweepNeverCreatedMarkets} from './plot/twitch.js';
import {analyticsFromEnv,marketFact} from './analytics.js';
import {createMarketProviders} from '../markets/factory.js';
import {chatMarkets} from '../markets/read.js';
import {marketViewRefresher} from '../markets/views.js';
import {BYTE_PROVIDER_ID} from '../markets/byte/program.js';
import {LolCreation,lolMarketWallet} from './lol-creation.js';
import {LolResolution} from './lol-resolution.js';
import {OpggLiveGame} from '../lol/opgg-live.js';
import {tradingWorkers} from './trading-creation.js';
import {CoinGeckoClient} from '../coingecko/client.js';
import {TradingChannels} from './trading-channels.js';
import {TradingChat} from './trading-chat.js';
import {TradingContextService} from './trading-context.js';
import {checkSolBalances,solBalanceAlertThreshold,SOL_BALANCE_CHECK_INTERVAL_MS} from './plot/sol-balance-alert.js';
const config=cloudConfig(),database=new Database(config.database,config.namespace,{directUrl:config.directDatabase}),owner=randomUUID(),analytics=analyticsFromEnv();
await database.migrate();
// Analytics too: the bounty worker reports `incentive_rejected` for registrations Byte refuses on a retry.
const providers=await createMarketProviders(database,process.env,analytics),projection=new TwitchProjection(database.pool,database.namespace);
const solBalanceThreshold=solBalanceAlertThreshold(process.env);
// Trading (#182, #185): nothing is built, and CoinGecko is never called, unless PLOT_TRADING_ENABLED=true. The loops and the chat announcements share one client.
const tradingCoinGecko=process.env.PLOT_TRADING_ENABLED==='true'?new CoinGeckoClient():undefined;
const tradingChat=tradingCoinGecko&&new TradingChat(database,{channels:new TradingChannels(database,{coingecko:tradingCoinGecko}),context:new TradingContextService(tradingCoinGecko),providers});
const bot=new CloudTwitchBot(database,{clientId:process.env.TWITCH_CLIENT_ID??'',clientSecret:process.env.TWITCH_CLIENT_SECRET??'',origin:config.origin,webhookOrigin:config.botWebhookOrigin,trading:tradingChat});
let stopping=false,lastSubscriptionCheck=0;
process.on('SIGTERM',()=>{stopping=true;});process.on('SIGINT',()=>{stopping=true;});
async function loop(name:string,work:(canRun:()=>Promise<boolean>)=>Promise<void>,pauseMs=5000){
 while(!stopping){
  let lost=false;
  try{if(await database.lease(name,owner,30)){
   const renew=setInterval(()=>{void database.lease(name,owner,30).then(ok=>{if(!ok)lost=true;}).catch(()=>{lost=true;});},8000);
   try{await work(async()=>!stopping&&!lost&&await database.ownsLease(name,owner));}finally{clearInterval(renew);}
  }}catch{console.error(`${name} cycle unavailable; retrying`);}
  if(!stopping)await delay(pauseMs);
 }
 await database.release(name,owner).catch(()=>{});
}
const lolLive=new OpggLiveGame();
const lol=process.env.PLOT_LOL_CREATION_ENABLED==='true'?new LolCreation(database,{live:lolLive},undefined,lolMarketWallet(process.env),providers.current.config.id,analytics):undefined;
const lolResolution=new LolResolution(database,undefined,lolLive);
// Automatic trading markets (#182): no loop unless PLOT_TRADING_ENABLED=true.
const trading=tradingWorkers(process.env,database,{providerId:providers.current.config.id,coingecko:tradingCoinGecko});
// Registers verified Byte bounties with Byte; only when the operator enabled them (PLOT_BYTE_INCENTIVES).
const byte=(()=>{try{return providers.get(BYTE_PROVIDER_ID);}catch{return null;}})();
// One instance: it remembers the reads still in flight and the providers that are down between cycles.
const refreshViews=marketViewRefresher(database,providers);
await Promise.all([
 ...(lol?[loop('lol-creation-worker',canRun=>lol.tick(canRun))]:[]),
 // Its own loop: paying a large market never delays closing or resolving another.
 loop('payout-worker',canRun=>payFinishedMarkets(database.pool,database.namespace,id=>providers.get(id).lifecycle,canRun,undefined,(market,attempts)=>analytics.fact('market_paid_out',{...marketFact(market),attempts},{operation:`${market.broadcaster}:${market.prediction}`}))),
 // Its own loop: balance alerts never wait on market work, and PLOT stays watched even when Byte is the default provider.
 ...(providers.plot?.solWalletBalances?[loop('sol-balance-worker',async canRun=>{
  if(!await canRun())return;
  const readings=await providers.plot!.solWalletBalances!();
  if(!await canRun())return;
  await checkSolBalances(database,readings,{thresholdLamports:solBalanceThreshold});
 },SOL_BALANCE_CHECK_INTERVAL_MS)]:[]),
 // Its own loop: a market that was never created ends canceled at close+60 s even while the reconcile cycle is busy with a slow one.
 loop('never-created-worker',canRun=>sweepNeverCreatedMarkets(database.pool,database.namespace,id=>providers.get(id).lifecycle,Date.now(),canRun,(market,result)=>analytics.fact('market_settled',{...marketFact(market),result},{operation:`${market.broadcaster}:${market.prediction}`})),5000),
 loop('lol-resolution-worker',canRun=>lolResolution.tick(canRun)),
 ...trading.map(worker=>loop(worker.name,canRun=>worker.tick(canRun))),
 // The chain view the feed shows: the API never reads the chain, so this loop always runs.
 loop('market-view-worker',canRun=>refreshViews(canRun),1000),
 ...(byte?.incentives?[loop('byte-incentive-worker',canRun=>byte.incentives!.registerPending(canRun))]:[]),
 // Confirms Byte bets whose viewer never came back to reconcile them.
 ...(byte?.reconcileSubmitted?[loop('byte-intent-worker',canRun=>byte.reconcileSubmitted!(canRun))]:[]),
 loop('twitch-chat-worker',canRun=>bot.sync(channel=>chatMarkets(database,providers,channel),canRun)),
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
