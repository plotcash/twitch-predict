import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {Router,type RequestHandler} from 'express';
import {z} from 'zod';
import {LolCreation,lolMarketWallet,type LolCreationSources} from './lol-creation.js';
import {LOL_REGIONS} from '../lol/opgg-mcp.js';
import {RiotNameVision} from '../lol/riot-name-vision.js';
import {TwitchStream,LOL_TWITCH_GAME_ID} from '../twitch-stream.js';
import {TwitchLiveFrames} from '../twitch-live-frame.js';
import {ChampionVision} from '../lol/champion-vision.js';
import type {Database} from './database.js';
import {unlinkedByteMarkets} from '../markets/byte/unlinked.js';
import type {Analytics} from './analytics.js';

const COOKIE='plot_lol_operator';
const SESSION_MS=8*60*60_000;
const passwordInput=z.object({password:z.string().min(1).max(1024)}).strict();
const channelInput=z.string().trim().toLowerCase().regex(/^[a-z0-9_]{1,40}$/);
const digest=(value:string)=>createHash('sha256').update(value).digest();

export function lolOperatorRouter(database:Database,password:string,sources:LolCreationSources|undefined,secure:boolean,env:NodeJS.ProcessEnv,providerId:string,analytics?:Analytics){
 const vision=env.OPENCODE_API_KEY?new ChampionVision({apiKey:env.OPENCODE_API_KEY,model:env.LOL_VISION_MODEL||undefined}):undefined;
 const router=Router(),operator=new LolCreation(database,sources,vision,lolMarketWallet(env),providerId,analytics);
 const nameReader=sources?.nameReader??((env.PLOT_LOL_NAME_READ_ENABLED==='true'||!secure&&env.PLOT_LOL_NAME_READ_DEV==='true')&&env.OPENCODE_API_KEY?new RiotNameVision(env.OPENCODE_API_KEY):undefined);
 const twitch=sources?.stream??new TwitchStream();
 const frames=sources?.frames??new TwitchLiveFrames();
 const passwordHash=digest(password);
 const cookie={httpOnly:true,secure,sameSite:'strict' as const,path:'/api/lol'};
 const sign=(expires:string)=>createHmac('sha256',password).update(JSON.stringify(['plot-lol-operator',database.namespace,expires])).digest('base64url');

 router.post('/session',async(req,res)=>{
  const body=passwordInput.safeParse(req.body);
  if(!body.success){res.status(400).json({error:'Ingresá la contraseña.'});return;}
  if(!await database.allowRequest('lol-operator-password',10)){
   res.set('Retry-After','60').status(429).json({error:'Demasiados intentos. Probá en un minuto.'});return;
  }
  if(!timingSafeEqual(digest(body.data.password),passwordHash)){
   res.status(401).json({error:'Contraseña incorrecta.'});return;
  }
  const expires=String(Date.now()+SESSION_MS);
  res.cookie(COOKIE,`${expires}.${sign(expires)}`,{...cookie,maxAge:SESSION_MS}).sendStatus(204);
 });

 router.use((req,res,next)=>{
  const value=req.get('cookie')?.split(';').map(part=>part.trim()).find(part=>part.startsWith(COOKIE+'='))?.slice(COOKIE.length+1)??'';
  const [expires,signature,extra]=value.split('.');
  const now=Date.now();
  if(extra!==undefined||!/^\d{13}$/.test(expires)||Number(expires)<=now||Number(expires)>now+SESSION_MS||!signature||!timingSafeEqual(digest(signature),digest(sign(expires)))){
   res.status(401).json({error:'Ingresá la contraseña de operador.'});return;
  }
  next();
 });

 const json=(handler:(...args:Parameters<RequestHandler>)=>Promise<unknown>):RequestHandler=>async(req,res,next)=>{
  try{await handler(req,res,next);}catch(error){
   res.status(error instanceof z.ZodError?400:'code' in Object(error)?503:400)
    .json({error:error instanceof z.ZodError?'Revisá los datos ingresados.':'code' in Object(error)?'El operador no está disponible.':(error as Error).message});
  }
 };

 router.delete('/session',(_req,res)=>res.clearCookie(COOKIE,cookie).sendStatus(204));
 router.get('/channels',json(async(_req,res)=>res.json({channels:await operator.channels()})));
 router.get('/settings/:channel',json(async(req,res)=>res.json(await operator.settings(channelInput.parse(req.params.channel)))));
 router.post('/settings/:channel',json(async(req,res)=>res.json(await operator.configure(channelInput.parse(req.params.channel),req.body))));
 router.post('/name-from-stream/:channel',json(async(req,res)=>{
  const channel=channelInput.parse(req.params.channel);
  const {region,liveFrame,previousFrame}=z.object({
   region:z.enum(LOL_REGIONS).optional(),liveFrame:z.boolean().default(false),
   previousFrame:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).parse(req.body??{});
  if(!nameReader){res.json({status:'unavailable'});return;}
  const abort=new AbortController();
  res.once('close',()=>abort.abort());
  const stream=await twitch.info(channel);
  if(abort.signal.aborted)return;
  if(!stream.live||stream.gameId!==LOL_TWITCH_GAME_ID){res.json({status:'no_frame'});return;}
  let frame:Awaited<ReturnType<TwitchStream['preview']>>|undefined;
  let frameId:string|undefined;
  if(liveFrame||!stream.previewImageUrl||!twitch.preview){
   const current=await frames.capture(channel,previousFrame,abort.signal).catch(()=>undefined);
   if(abort.signal.aborted)return;
   if(!current){res.json({status:current===null?'no_new_frame':'live_capture_unavailable'});return;}
   frame=current;
   frameId=current.id;
  }else{
   frame=await twitch.preview(stream.previewImageUrl).catch(()=>undefined);
  }
  if(abort.signal.aborted)return;
  if(!frame){res.json({status:'no_new_frame'});return;}
  const downloadedAt=Date.now();
  const name=await nameReader.read(frame.dataUrl,abort.signal).catch(()=>undefined);
  if(abort.signal.aborted)return;
  if(!name){res.json({status:name===null?'not_visible':'unavailable',frameId});return;}
  const discovery=await operator.discover(channel,{name:name.name,region},{stream,preview:frame,downloadedAt}).catch(()=>undefined);
  if(abort.signal.aborted)return;
  res.json({status:'found',...name,discovery,...(!discovery?{warning:'No pudimos completar la comprobación en OP.GG.'}:{})});
 }));
 router.get('/byte-links',json(async(_req,res)=>res.json({markets:await unlinkedByteMarkets(database)})));
 router.post('/discover/:channel',json(async(req,res)=>res.json(await operator.discover(channelInput.parse(req.params.channel),req.body))));
 router.post('/verify/:channel',json(async(req,res)=>res.json(await operator.verify(channelInput.parse(req.params.channel),req.body))));
 router.post('/create/:channel',json(async(req,res)=>{
  const result=await operator.create(channelInput.parse(req.params.channel));
  res.status(result.status==='pending_chain'?201:409).json(result);
 }));
 return router;
}
