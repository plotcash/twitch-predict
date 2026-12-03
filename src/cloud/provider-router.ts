import {readMarkets} from '../markets/read.js';
import {Router,type Request} from 'express';
import {z} from 'zod';
import {SessionError} from '../identity.js';
import type {MarketProvider,ProviderAction,ProviderInput} from '../markets/provider.js';
import {ProviderError} from '../markets/provider.js';
import type {Accounts} from './accounts.js';
import type {Database} from './database.js';
import {TwitchProjection} from './plot/twitch.js';
export function providerRouter(provider:MarketProvider,database:Database,accounts:Accounts){
 const router=Router(),projection=new TwitchProjection(database.pool,database.namespace);
 const marketCache=new Map<string,{expires:number;value:Promise<Awaited<ReturnType<typeof readMarkets>>>}>();
 const cachedMarkets=(filter?:string)=>{const key=filter??'',previous=marketCache.get(key);if(previous&&previous.expires>Date.now())return previous.value;const value=readMarkets(database,provider,filter).catch(error=>{marketCache.delete(key);throw error;});if(marketCache.size>=100)marketCache.delete(marketCache.keys().next().value!);marketCache.set(key,{expires:Date.now()+3000,value});return value;};
 const actor=(request:Request)=>accounts.me(request.get('authorization')?.replace(/^Bearer /,'')??'');
 router.get('/config',(_req,res)=>res.json(provider.config));
 router.get('/packages',(_req,res)=>res.json(provider.packages()));
 router.get('/account',async(req,res)=>{try{const user=await actor(req);if(!user.wallet)throw new ProviderError('Wallet not verified',403);const {rows}=await database.query<{broadcaster:string;prediction:string}>('SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1',[database.namespace]);res.json(await provider.account(user.wallet,rows));}catch(error){res.status(error instanceof SessionError?401:503).json({error:'Account unavailable'});}});
 router.get('/markets',async(req,res)=>{try{const filter=z.string().regex(/^\d{1,40}$/).optional().parse(req.query.plotBroadcaster);res.json({markets:await cachedMarkets(filter)});}catch(error){res.status(error instanceof z.ZodError?400:503).json({error:'Markets unavailable'});}});
 router.post('/markets',async(req,res)=>{try{const user=await actor(req);if(!user.isStreamer)throw new Error('Streamer permission required');const body=z.object({broadcaster:z.string(),prediction:z.string(),outcomes:z.array(z.string()),closesAt:z.string(),timeoutAt:z.string(),title:z.string().optional(),labels:z.record(z.string(),z.string()).optional()}).strict().parse(req.body);await projection.register(user,body);res.status(201).json({status:'registered'});}catch{res.status(403).json({error:'Market not registered'});}});
 const invoke=(action:ProviderAction,options:Partial<ProviderInput>={})=>async(req:Request,res:import('express').Response)=>{
  try{const user=await actor(req);if(!user.wallet)throw new ProviderError('Wallet not verified',403);
   if(user.isStreamer&&['intent.prepare','action.prepare'].includes(action)&&req.body?.operation!=='claim')throw new ProviderError('Streamer accounts cannot bet',403);
   res.json(await provider.invoke(action,user,{...options,id:typeof req.params.id==='string'?req.params.id:undefined,key:req.get('Idempotency-Key'),body:req.body??{}}));
  }catch(error){res.status(error instanceof SessionError?401:error instanceof ProviderError?error.status:error instanceof z.ZodError?400:409).json({error:error instanceof ProviderError?error.message:'Operation pending verification or unavailable',...(error instanceof ProviderError?{code:error.code}:{})});}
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
 for(const [prefix,managed] of [['/intents',false],['/managed-intents',true]] as const){
  router.post(prefix,invoke('intent.prepare',{managed}));
  router.get(`${prefix}/:id`,invoke('intent.get',{managed}));
  router.post(`${prefix}/:id/submit`,invoke('intent.submit',{managed}));
  router.post(`${prefix}/:id/reconcile`,invoke('intent.reconcile',{managed}));
  router.post(`${prefix}/:id/recover`,invoke('intent.recover',{managed}));
 }
 router.post('/purchases',invoke('purchase.start'));
 router.get('/purchases/:id',invoke('purchase.get'));
 router.post('/actions',invoke('action.prepare'));
 router.post('/actions/:id/submit',invoke('action.submit'));
 router.get('/actions/:id',invoke('action.get'));
 return router;
}
