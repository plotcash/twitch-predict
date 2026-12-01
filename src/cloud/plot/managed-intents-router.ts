import {Router,type Request} from 'express';
import {z} from 'zod';
import type {ManagedIntents} from './managed-intents.js';

const u64=z.string().regex(/^(0|[1-9][0-9]*)$/).refine(value=>BigInt(value)<=0xffffffffffffffffn);
const identity=z.string().regex(/^[0-9a-f]{64}$/);
const body=z.discriminatedUnion('operation',[
  z.object({wallet:z.string().min(32).max(44),operation:z.literal('place_prediction'),parameters:z.object({marketIdentity:identity,option:z.number().int().min(0).max(255),amount:u64.refine(value=>value!=='0'),sequence:u64}).strict()}).strict(),
  z.object({wallet:z.string().min(32).max(44),operation:z.literal('claim'),parameters:z.object({marketIdentity:identity}).strict()}).strict(),
]);
const submitBody=z.object({signature:z.string().min(64).max(90)}).strict();

/** Mount at /api/plot/v1/managed-intents. Managed wallets submit their own transaction. */
export function createManagedIntentsRouter(service:ManagedIntents,resolveUser:(request:Request)=>Promise<string|null>):Router{
  const router=Router();
  router.use(async(req,res,next)=>{
    try{const user=await resolveUser(req);if(!user){res.status(401).json({error:'unauthorized'});return;}res.locals.plotUserId=user;next();}
    catch{res.status(503).json({error:'authentication_unavailable'});}
  });
  router.post('/',async(req,res)=>{
    const parsed=body.safeParse(req.body),key=req.get('Idempotency-Key');
    if(!parsed.success||!key||key.length>128){res.status(400).json({error:'invalid_request'});return;}
    try{res.json(await service.prepare({userId:res.locals.plotUserId,idempotencyKey:key,...parsed.data}));}
    catch{res.status(409).json({error:'intent_not_prepared'});}
  });
  router.get('/:id',async(req,res)=>{
    try{res.json(await service.getIntent(res.locals.plotUserId,req.params.id));}
    catch{res.status(404).json({error:'intent_not_found'});}
  });
  router.post('/:id/submit',async(req,res)=>{
    const parsed=submitBody.safeParse(req.body);
    if(!parsed.success){res.status(400).json({error:'invalid_request'});return;}
    try{
      const signature=await service.submit(res.locals.plotUserId,req.params.id,parsed.data.signature);
      res.json({signature,status:'confirmed'});
    }catch{res.status(503).json({error:'submission_unconfirmed',intentId:req.params.id});}
  });
  router.post('/:id/reconcile',async(req,res)=>{
    try{res.json(await service.reconcile(res.locals.plotUserId,req.params.id));}
    catch{res.status(503).json({error:'reconciliation_unavailable',intentId:req.params.id});}
  });
  return router;
}
