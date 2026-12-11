import type {MarketProviders} from '../markets/registry.js';
import {fundMarketIntent} from '../markets/funding.js';
import {readMarkets,type MarketScope} from '../markets/read.js';
import {Router,type Request} from 'express';
import {z} from 'zod';
import {SessionError} from '../identity.js';
import type {IncentiveAction,MarketProvider,ProviderAction,ProviderInput} from '../markets/provider.js';
import {ProviderError} from '../markets/provider.js';
import type {Accounts} from './accounts.js';
import {cacheConfig} from './config-cache.js';
import {marketStreamHub,type MarketStreamHub} from './market-stream.js';
import type {Database} from './database.js';
import {TwitchProjection} from './plot/twitch.js';
export function providerRouter(providers:MarketProviders,database:Database,accounts:Accounts,o:{marketStreams?:MarketStreamHub;/** PLOT_TRADING_ENABLED: the app asks for trading only when the config says so. */trading?:boolean}={}){
 const provider=providers.current;
 // The default account and lane stay PLOT so its markets keep working; `current` tells the app which provider sets its balance and purchase.
 const plot=providers.plot??provider;
 const router=Router(),projection=new TwitchProjection(database.pool,database.namespace,provider.config.id);
 const marketCache=new Map<string,{expires:number;value:Promise<Awaited<ReturnType<typeof readMarkets>>>}>();
 const cachedMarkets=(key:string,scope:MarketScope)=>{const previous=marketCache.get(key);if(previous&&previous.expires>Date.now())return previous.value;const value=readMarkets(database,providers,scope,{trading:o.trading??true}).catch(error=>{marketCache.delete(key);throw error;});if(marketCache.size>=100)marketCache.delete(marketCache.keys().next().value!);marketCache.set(key,{expires:Date.now()+1000,value});return value;};
 // ?ids= lists up to 100 markets as broadcaster:prediction (split at the first ':'), deduplicated; never with plotBroadcaster.
 const marketIds=z.string().transform(value=>value.split(',')).pipe(z.array(z.string().regex(/^[^:,\s]{1,128}:[^,\s]{1,128}$/)).min(1).max(100)).transform(ids=>[...new Set(ids)].sort());
 const marketsQuery=z.object({plotBroadcaster:z.string().regex(/^\d{1,40}$/).optional(),ids:marketIds.optional()}).refine(query=>query.plotBroadcaster===undefined||query.ids===undefined);
 const marketScope=(query:unknown):[string,MarketScope]=>{
  const {plotBroadcaster,ids}=marketsQuery.parse(query);
  if(ids)return [`ids:${ids.join(',')}`,{kind:'ids',ids:ids.map(id=>{const at=id.indexOf(':');return {broadcaster:id.slice(0,at),prediction:id.slice(at+1)};})}];
  return plotBroadcaster?[`b:${plotBroadcaster}`,{kind:'broadcaster',id:plotBroadcaster}]:['feed',{kind:'feed'}];
 };
 const actor=(request:Request)=>accounts.me(request.get('authorization')?.replace(/^Bearer /,'')??'');
 router.get('/config',(_req,res)=>{cacheConfig(res,'public').json({...plot.config,current:{id:provider.config.id,asset:provider.config.asset},...(o.trading?{trading:true}:{})});});
 router.get('/packages',(_req,res)=>{const body=plot.packages();cacheConfig(res,'public').json(body);});
 router.get('/account',async(req,res)=>{
  try{
   const user=await actor(req);
   if(!user.wallet)throw new ProviderError('Wallet not verified',403);
   const id=z.string().min(1).max(128).optional().parse(req.query.providerId);
   const target=id?providers.get(id):plot;
   // Each provider finds the wallet's own markets; the history of markets is not read here.
   res.json(await target.account(user.wallet));
  }catch(error){
   res.status(error instanceof SessionError?401:error instanceof z.ZodError?400:503).json({error:'Account unavailable'});
  }
 });
 router.get('/markets',async(req,res)=>{try{const [key,scope]=marketScope(req.query);res.json({markets:await cachedMarkets(key,scope)});}catch(error){res.status(error instanceof z.ZodError?400:503).json({error:'Markets unavailable'});}});
 // The same body as GET /markets, pushed when it changes. Public like it; 429 past the global limit, and the app falls back to polling.
 // Only the feed: every distinct scope would be one more database read per second, and the apps filter the feed themselves.
 const streams=o.marketStreams??marketStreamHub();
 router.get('/markets/stream',(req,res)=>{
  let key:string,scope:MarketScope;
  try{[key,scope]=marketScope(req.query);if(scope.kind!=='feed')throw new Error('Only the feed streams');}catch{res.status(400).json({error:'Markets unavailable'});return;}
  const close=streams.open(key,()=>cachedMarkets(key,scope),{write:chunk=>{res.write(chunk);},end:()=>{res.end();},buffered:()=>res.writableLength,destroy:()=>{res.destroy();}});
  if(!close){res.status(429).set('Retry-After','30').json({error:'Too many streams'});return;}
  // no-transform and X-Accel-Buffering keep proxies from compressing or holding the events; the hub writes only after this flush.
  res.status(200).set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
  res.flushHeaders();
  // The response, not the request, closes when the client leaves.
  res.on('close',close);
 });
 router.post('/markets',async(req,res)=>{try{const user=await actor(req);if(!user.isStreamer)throw new Error('Streamer permission required');const body=z.object({broadcaster:z.string(),prediction:z.string(),outcomes:z.array(z.string()),closesAt:z.string(),timeoutAt:z.string(),title:z.string().optional(),labels:z.record(z.string(),z.string()).optional()}).strict().parse(req.body);await projection.register(user,body);res.status(201).json({status:'registered'});}catch{res.status(403).json({error:'Market not registered'});}});
 const marketParams=z.object({broadcaster:z.string().min(1).max(128),prediction:z.string().min(1).max(128)});
 const providerId=z.string().regex(/^[a-z0-9-]{1,64}$/);
 const respondError=(res:import('express').Response,error:unknown)=>{
  res.status(error instanceof SessionError?401:error instanceof ProviderError?error.status:error instanceof z.ZodError?400:409).json({error:error instanceof ProviderError?error.message:'Operation pending verification or unavailable',...(error instanceof ProviderError?{code:error.code}:{})});
 };
 const invoke=(action:ProviderAction,options:Partial<ProviderInput>={})=>async(req:Request,res:import('express').Response)=>{
  try{const user=await actor(req);if(!user.wallet)throw new ProviderError('Wallet not verified',403);
   if(user.isStreamer&&['intent.prepare','action.prepare'].includes(action)&&req.body?.operation!=='claim')throw new ProviderError('Streamer accounts cannot bet',403);
   const market=req.params.prediction===undefined?undefined:marketParams.parse(req.params);
   const legacyPlotAction=action.startsWith('intent.')||action.startsWith('order.')||action.startsWith('payment.');
   const target=req.params.providerId!==undefined?providers.get(providerId.parse(req.params.providerId)):
    market?(await providers.forMarket(database,market.broadcaster,market.prediction)).provider:
    legacyPlotAction?(providers.plot??provider):provider;
   res.json(await target.invoke(action,user,{...options,market,id:typeof req.params.id==='string'?req.params.id:undefined,key:req.get('Idempotency-Key'),body:req.body??{}}));
  }catch(error){respondError(res,error);}
 };
 for(const [prefix,currency] of [['','SOL'],['/usdc','USDC']] as const){
  router.post(`${prefix}/orders`,invoke('order.create',{currency}));
  router.get(`${prefix}/orders/pending`,invoke('order.pending',{currency}));
  router.post(`${prefix}/orders/:id/prepare`,invoke('order.prepare',{currency}));
  router.post(`${prefix}/orders/:id/payment`,invoke('order.confirm',{currency}));
  router.post(`${prefix}/orders/:id/reconcile`,invoke('order.reconcile',{currency}));
  router.post(`${prefix}/orders/:id/recover`,invoke('order.recover',{currency}));
  router.post(`${prefix}/orders/:id/confirm`,invoke('order.mock-confirm',{currency}));
 }
 router.post('/sol/broadcast',invoke('payment.broadcast'));
 router.post('/sol/expired-absent',invoke('payment.expired-absent'));
 router.post('/managed-intents/warm',invoke('intent.warm',{managed:true}));
 for(const [prefix,managed] of [['/intents',false],['/managed-intents',true]] as const){
  router.post(prefix,invoke('intent.prepare',{managed}));
  router.get(`${prefix}/:id`,invoke('intent.get',{managed}));
  router.post(`${prefix}/:id/submit`,invoke('intent.submit',{managed}));
  router.post(`${prefix}/:id/reconcile`,invoke('intent.reconcile',{managed}));
  router.post(`${prefix}/:id/recover`,invoke('intent.recover',{managed}));
 }
 // Managed intents of a given provider (Byte bets); the legacy routes above stay on PLOT.
 const providerIntents='/providers/:providerId/managed-intents';
 router.post(providerIntents,invoke('intent.prepare',{managed:true}));
 router.get(`${providerIntents}/:id`,invoke('intent.get',{managed:true}));
 router.post(`${providerIntents}/:id/submit`,invoke('intent.submit',{managed:true}));
 router.post(`${providerIntents}/:id/reconcile`,invoke('intent.reconcile',{managed:true}));
 router.post(`${providerIntents}/:id/recover`,invoke('intent.recover',{managed:true}));
 router.post(`${providerIntents}/:id/broadcast`,invoke('intent.broadcast',{managed:true}));
 // Bounties: only providers that take them (Byte with PLOT_BYTE_INCENTIVES); the others answer 404.
 const incentivesOf=(target:MarketProvider)=>{if(!target.incentives)throw new ProviderError('Bounties are not available for this market.',404,'incentives_unavailable');return target.incentives;};
 router.get('/markets/:broadcaster/:prediction/incentive-quote',async(req,res)=>{
  try{
   const user=await actor(req),market=marketParams.parse(req.params),option=z.string().min(1).max(128).parse(req.query.option);
   res.json(await incentivesOf((await providers.forMarket(database,market.broadcaster,market.prediction)).provider).quote(user,market,option));
  }catch(error){respondError(res,error);}
 });
 const incentive=(action:IncentiveAction)=>async(req:Request,res:import('express').Response)=>{
  try{const user=await actor(req);if(!user.wallet)throw new ProviderError('Wallet not verified',403);
   const target=providers.get(providerId.parse(req.params.providerId));
   res.json(await incentivesOf(target).invoke(action,user,{id:typeof req.params.id==='string'?req.params.id:undefined,key:req.get('Idempotency-Key'),body:req.body??{}}));
  }catch(error){respondError(res,error);}
 };
 const incentiveIntents='/providers/:providerId/incentive-intents';
 router.post(incentiveIntents,incentive('incentive.prepare'));
 router.get(`${incentiveIntents}/:id`,incentive('incentive.get'));
 router.post(`${incentiveIntents}/:id/submit`,incentive('incentive.submit'));
 router.post(`${incentiveIntents}/:id/reconcile`,incentive('incentive.reconcile'));
 router.post(`${incentiveIntents}/:id/broadcast`,incentive('incentive.broadcast'));
 router.post('/purchases',invoke('purchase.start'));
 router.get('/purchases/:id',invoke('purchase.get'));
 router.post('/actions',invoke('action.prepare'));
 router.post('/actions/:id/submit',invoke('action.submit'));
 router.get('/actions/:id',invoke('action.get'));
 const marketActions='/markets/:broadcaster/:prediction/actions';
 router.post(marketActions,invoke('action.prepare'));
 router.post(`${marketActions}/:id/submit`,invoke('action.submit'));
 router.get(`${marketActions}/:id`,invoke('action.get'));
 router.post(`${marketActions}/:id/onramp`,async(req,res)=>{
  try{
   const market=marketParams.parse(req.params);
   const intentId=z.string().min(1).max(128).parse(req.params.id);
   const {receiptEmail}=z.object({receiptEmail:z.string().email().max(254)}).strict().parse(req.body);
   res.json(await fundMarketIntent(database,providers,await actor(req),market,intentId,receiptEmail));
  }catch(error){respondError(res,error);}
 });
 return router;
}
