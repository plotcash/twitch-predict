import {createHash} from 'node:crypto';
import {Router,type Request} from 'express';
import {z} from 'zod';
import type {PaymentReconciler} from './reconcile.js';
import type {PostgresMockPaymentProvider} from './payment.js';
import {SolPreflightRejectedError,type SolPaymentProvider} from './sol-payment.js';
import type {UsdcPaymentProvider} from './usdc-payment.js';
import type {TwitchProjection} from './twitch.js';
import type {Pool} from 'pg';
import {twitchMarketHash} from './identity.js';
import {PointsSessionError} from '../../points-identity.js';
import {PLOT_PACKAGES} from '../../plot/packages.js';

export interface PlotActor { id:string; wallet:string|null; twitch:{id:string;login?:string;displayName?:string}|null; isStreamer?:boolean }
export interface PlotRouterDependencies {
 payments:PaymentReconciler;
 intentsRouter?:import('express').Router;
 managedIntentsRouter?:import('express').Router;
 accountRead?:(wallet:string)=>Promise<unknown>;
 /** Shared window for the public market list; 0 disables it (tests). */
 marketsCacheMs?:number;
 chainMarketRead?:(broadcaster:string,prediction:string)=>Promise<{chainStatus:string;options:{id:string;optionIndex:number;stake:string}[];streamerBps:number;treasuryBps:number;streamerFee:string|null;treasuryFee:string|null}>;
 twitch?:TwitchProjection;
 read?:{pool:Pool;namespace:string};
 mock:PostgresMockPaymentProvider;
 sol?:SolPaymentProvider;
 usdc?:UsdcPaymentProvider;
 usdcPayments?:import('./reconcile.js').PaymentReconciler;
 actor:(req:Request)=>Promise<PlotActor>;
 /** Explicitly enabled in test deployments only. */
 allowMockConfirmation:boolean;
}
const packages={small:'600',medium:'400',...Object.fromEntries(Object.entries(PLOT_PACKAGES).map(([id,p])=>[id,p.plot]))} as Record<string,string>;
const input=z.object({idempotencyKey:z.string().min(1).max(128),package:z.enum(['small','medium','plot-1000','plot-3000','plot-5000'])}).strict();
const key=(actor:string,id:string)=>createHash('sha256').update(JSON.stringify([actor,id])).digest('hex');
export function plotRouter(deps:PlotRouterDependencies){
 const router=Router();
 router.get('/packages',(_req,res)=>{
  const configured=deps.sol?.packages()??[],usdc=deps.usdc?.packages()??[];
  res.json({network:'devnet',solEnabled:!!deps.sol,usdcEnabled:!!deps.usdc,packages:Object.keys(PLOT_PACKAGES).map(id=>({id,plot:packages[id],lamports:configured.find(p=>p.plot===packages[id])?.lamports??null,usdc:usdc.find(p=>p.plot===packages[id])?.units??null}))});
 });
 router.get('/account',async(req,res)=>{try{
  const actor=await deps.actor(req);if(!actor.wallet){res.status(403).json({error:'Wallet not verified'});return;}
  if(!deps.accountRead){res.status(503).json({error:'PLOT read unavailable'});return;}
  res.json(await deps.accountRead(actor.wallet));
 }catch(error){res.status(error instanceof PointsSessionError?401:503).json({error:'PLOT read unavailable'});}});
 router.post('/orders',async(req,res)=>{try{
  const actor=await deps.actor(req);if(!actor.wallet){res.status(403).json({error:'Wallet not verified'});return;}
  const body=input.parse(req.body),id=key(actor.id,body.idempotencyKey);
  res.json(await deps.payments.create({id,wallet:actor.wallet,amount:packages[body.package]}));
 }catch{res.status(400).json({error:'Could not create the order'});}});
 router.post('/orders/:idempotencyKey/confirm',async(req,res)=>{try{
  if(!deps.allowMockConfirmation){res.sendStatus(404);return;}
  const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  const id=key(actor.id,String(req.params.idempotencyKey));await deps.mock.confirm(id,actor.wallet);res.json({status:'paid',simulated:true});
 }catch{res.status(400).json({error:'Could not confirm the order'});}});
 router.post('/orders/:idempotencyKey/prepare',async(req,res)=>{try{
  if(!deps.sol){res.sendStatus(404);return;}const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  res.json(await deps.sol.prepare(key(actor.id,String(req.params.idempotencyKey)),actor.wallet));
 }catch{res.status(409).json({error:'Could not prepare the payment'});}});
 router.post('/orders/:idempotencyKey/payment',async(req,res)=>{try{
  if(!deps.sol){res.sendStatus(404);return;}const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  const body=z.object({signature:z.string().min(80).max(90)}).strict().parse(req.body),id=key(actor.id,String(req.params.idempotencyKey));
  await deps.sol.confirm(id,actor.wallet,body.signature);res.json(await deps.payments.reconcile(id));
 }catch{res.status(409).json({error:'Payment pending verification or reconciliation'});}});
 router.post('/usdc/orders',async(req,res)=>{try{
  const actor=await deps.actor(req);if(!actor.wallet){res.status(403).json({error:'Wallet not verified'});return;}
  if(!deps.usdcPayments)throw new Error('USDC disabled');
  const body=input.parse(req.body),id=key(actor.id,body.idempotencyKey);
  res.json(await deps.usdcPayments.create({id,wallet:actor.wallet,amount:packages[body.package]}));
 }catch{res.status(400).json({error:'Could not create the order'});}});
 router.post('/usdc/orders/:idempotencyKey/prepare',async(req,res)=>{try{
  if(!deps.usdc){res.sendStatus(404);return;}const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  res.json(await deps.usdc.prepare(key(actor.id,String(req.params.idempotencyKey)),actor.wallet));
 }catch{res.status(409).json({error:'Could not prepare the payment'});}});
 router.post('/usdc/orders/:idempotencyKey/payment',async(req,res)=>{try{
  if(!deps.usdc||!deps.usdcPayments){res.sendStatus(404);return;}const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  const body=z.object({signature:z.string().min(64).max(90)}).strict().parse(req.body),id=key(actor.id,String(req.params.idempotencyKey));
  await deps.usdc.confirm(id,actor.wallet,body.signature);res.json(await deps.usdcPayments.reconcile(id));
 }catch{res.status(409).json({error:'Payment pending verification or reconciliation'});}});
 router.post('/sol/broadcast',async(req,res)=>{try{
  if(!deps.sol){res.sendStatus(404);return;}const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  const body=z.object({transaction:z.string().min(64).max(3000)}).strict().parse(req.body);
  const signature=await deps.sol.broadcast(actor.wallet,body.transaction);
  res.json({signature});
 }catch(error){
  if(error instanceof SolPreflightRejectedError){res.status(422).json({code:'preflight_rejected',error:error.message});return;}
  res.status(409).json({error:'Could not send the payment to Solana Devnet'});
 }});
 router.post('/sol/expired-absent',async(req,res)=>{try{
  if(!deps.sol){res.sendStatus(404);return;}const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  const body=z.object({signature:z.string().min(80).max(90),blockhash:z.string().min(32).max(48)}).strict().parse(req.body);
  res.json({expiredAbsent:await deps.sol.expiredAbsent(body.signature,body.blockhash)});
 }catch{res.status(409).json({error:'Could not verify the payment expiry'});}});
 router.post('/orders/:idempotencyKey/reconcile',async(req,res)=>{try{
  const actor=await deps.actor(req);if(!actor.wallet){res.sendStatus(403);return;}
  const id=key(actor.id,String(req.params.idempotencyKey));const order=await (deps.sol??deps.mock).getOrder(id);
  if(!order||order.wallet!==actor.wallet){res.sendStatus(404);return;}
  res.json(await deps.payments.reconcile(id));
 }catch{res.status(409).json({error:'Payment pending verification or reconciliation'});}});
 if(deps.read)router.get('/markets',marketReadHandler(deps.read.pool,deps.read.namespace,deps.chainMarketRead,undefined,{cacheMs:deps.marketsCacheMs}));
 router.post('/markets',async(req,res)=>{try{
  if(!deps.twitch){res.sendStatus(503);return;}
  const actor=await deps.actor(req),body=z.object({broadcaster:z.string().min(1).max(128),prediction:z.string().min(1).max(128),outcomes:z.array(z.string().min(1).max(128)).min(2).max(6),closesAt:z.iso.datetime(),timeoutAt:z.iso.datetime()}).strict().parse(req.body);
  if(!actor.isStreamer)throw new Error('Streamer approval required');
  await deps.twitch.register(actor,body);res.status(201).json({status:'registered'});
 }catch{res.status(400).json({error:'Could not register the market'});}});
 return router;
}

/** `channelOf` labels markets stored before the broadcaster login was recorded. */
export function marketReadHandler(pool:Pool,namespace:string,chainMarketRead?:PlotRouterDependencies['chainMarketRead'],channelOf?:(res:import('express').Response,broadcaster:string)=>{login:string}|null,options:{cacheMs?:number}={}){
 // Every viewer polls the same list; one shared read per window keeps Solana RPC off the request path.
 const cacheMs=options.cacheMs??0,cache=new Map<string,{at:number;markets:Promise<unknown[]>}>();
 return async (req:Request,res:import('express').Response)=>{try{
  const filter=z.string().regex(/^\d{1,40}$/).optional().safeParse(req.query.plotBroadcaster);
  if(!filter.success){res.status(400).json({error:'Invalid Twitch channel'});return;}
  const key=filter.data??'',hit=cache.get(key);
  if(cacheMs>0&&hit&&Date.now()-hit.at<cacheMs){res.json({markets:await hit.markets});return;}
  const markets=readMarkets(filter.data??null,res);
  if(cacheMs>0){if(cache.size>200)for(const [k,v] of cache)if(Date.now()-v.at>=cacheMs)cache.delete(k);const entry={at:Date.now(),markets};cache.set(key,entry);markets.catch(()=>{if(cache.get(key)===entry)cache.delete(key);});}
  res.json({markets:await markets});
 }catch{res.status(503).json({error:'Markets unavailable'});}};
 async function readMarkets(broadcasterFilter:string|null,res:import('express').Response):Promise<unknown[]>{
  const {rows}=await pool.query(`SELECT broadcaster,broadcaster_login,broadcaster_name,prediction,title,outcomes,outcome_labels,phase,winner,closes_at,timeout_at
   FROM plot_private.plot_twitch_markets
   WHERE namespace=$1 AND ($2::text IS NULL OR (broadcaster=$2 AND prediction LIKE 'plot-%'))
   ORDER BY created_at DESC NULLS LAST, closes_at DESC, broadcaster, prediction LIMIT 100`,[namespace,broadcasterFilter]);
  const markets=await Promise.all(rows.map(async m=>{
   let chain:Awaited<ReturnType<NonNullable<PlotRouterDependencies['chainMarketRead']>>>|null=null;
   if(chainMarketRead)try{const candidate=await chainMarketRead(m.broadcaster,m.prediction);const ids=candidate.options.map(o=>o.id);if(ids.length===m.outcomes.length&&new Set(ids).size===ids.length&&m.outcomes.every((id:string)=>ids.includes(id)))chain=candidate;}catch{/* Source unavailable: never infer chain state. */}
   let login:string|null=m.broadcaster_login??null;if(!login&&channelOf)try{login=channelOf(res,m.broadcaster)?.login??null;}catch{/* Label only. */}
   return {id:`${m.broadcaster}:${m.prediction}`,broadcasterId:m.broadcaster,broadcasterLogin:login,broadcasterName:m.broadcaster_name??null,predictionId:m.prediction,marketIdentity:twitchMarketHash(m.broadcaster,m.prediction),title:m.title,options:m.outcomes.map((id:string)=>{const option=chain?.options.find(o=>o.id===id);return {id,label:m.outcome_labels?.[id]??null,stake:option?.stake??null,optionIndex:option?.optionIndex??null};}),twitchStatus:m.phase,winnerId:m.winner,chainStatus:chain?.chainStatus??null,streamerBps:chain?.streamerBps??null,treasuryBps:chain?.treasuryBps??null,streamerFee:chain?.streamerFee??null,treasuryFee:chain?.treasuryFee??null,closesAt:m.closes_at.toISOString(),timeoutAt:m.timeout_at.toISOString()};
  }));return markets;
 }
}
