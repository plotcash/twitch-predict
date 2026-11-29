import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {Funding} from '../funding.js';
import {fundingRouter} from '../funding-router.js';
import {PointsSessionError} from '../points-identity.js';
import {contentSecurityPolicyForPath} from '../content-security-policy.js';
import {LiveMarkets} from './live.js';
import {Waitlist} from '../waitlist.js';
import {TwitchChannelSearch} from '../twitch-search.js';
import express from 'express';
import {z} from 'zod';
import {Points} from '../points.js';
import {ByteService} from '../byte.js';
import {byteRouter} from '../byte-router.js';
import {ByteTwitchMirror} from '../byte-twitch.js';
import {TwitchSource} from '../twitch-source.js';
import {twitchChannel} from '../mobile-model.js';
import {capabilities} from '../market-contract.js';
import {ProposalError} from '../proposals.js';
import {Documents} from './documents.js';
import {CloudAuth} from './auth.js';
import {Connection} from '@solana/web3.js';
import {createMemoVerifier,MEMO_PROGRAM} from '../pollar-memo.js';
import {CloudGoogleAuth} from './google-auth.js';
import {CloudTwitchAuth} from './twitch-auth.js';
import {CloudTwitchBot} from './twitch-bot.js';
import {proposalsRouter, type ProposalActorResolver} from '../proposals-router.js';
import {ProposalService} from '../proposals-service.js';
import {cloudConfig} from './config.js';
import {plotRouter,marketReadHandler,type PlotRouterDependencies} from './plot/router.js';
import {EventSubAdapter} from './plot/twitch-adapter.js';
import {TwitchProjection} from './plot/twitch.js';
export function cloudApp(documents:Documents,env:NodeJS.ProcessEnv=process.env,plot?:PlotRouterDependencies){
 const config=cloudConfig(env),app=express(),channelSearch=new TwitchChannelSearch();app.disable('x-powered-by');app.set('trust proxy',false);
 const allowedOrigins=new Set(config.origins);
 const allowedHostToOrigin=new Map(config.origins.map(o=>[new URL(o).host.toLowerCase(),o]));
 const requestOrigin=new AsyncLocalStorage<string>();
 const activeOrigin=()=>requestOrigin.getStore()??config.origin;
 const resolveValidatedOrigin=(req:express.Request)=>{
  const origin=req.get('origin');
  if(origin&&allowedOrigins.has(origin))return origin;
  const rawHost=(req.get('x-forwarded-host')??req.get('host')??'').split(',')[0].trim().toLowerCase();
  if(rawHost&&allowedHostToOrigin.has(rawHost))return allowedHostToOrigin.get(rawHost)!;
  return config.origin;
 };
 const serveWeb=env.PLOT_SERVE_WEB==='true';
 const webRoot=resolve(env.PLOT_WEB_ROOT??(existsSync(resolve('dist/web/app.html'))?'dist/web':'public'));
 const bot=new CloudTwitchBot(documents,{clientId:env.TWITCH_CLIENT_ID??'',clientSecret:env.TWITCH_CLIENT_SECRET??'',origin:activeOrigin,webhookOrigin:env.TWITCH_BOT_WEBHOOK_ORIGIN??activeOrigin,onchain:env.PLOT_ONCHAIN_ENABLED==='true'});
 // Plan 2 mount: the bot derives viewer !plot crear to the proposal service (same aggregate + Documents).
 // accountForTwitch is a read-only lookup resolved BEFORE any documents.update (no nested runtime updates).
 bot.mountProposals({
  submit:async args=>{
   const p=new Points('',documents);await p.load();
   const proposal=await new ProposalService(p).submit(args);
   return {id:proposal.id,shortId:proposal.shortId,text:`Propuesta ${proposal.shortId} enviada al streamer; pendiente de aprobación.`};
  },
  accountForTwitch:async twitchId=>{const p=new Points('',documents);await p.load();return p.accountForTwitch(twitchId);},
 });
 const liveMarkets=new LiveMarkets(documents);app.locals.liveMarkets=liveMarkets;
 const extensionOrigins=new Set(config.extensionIds.map(id=>`chrome-extension://${id}`));
 const extensionIdSchema=z.string().refine(id=>config.extensionIds.includes(id));
 app.use((req,res,next)=>{
  const rawHost=(req.get('x-forwarded-host')??req.get('host')??'').split(',')[0].trim().toLowerCase();
  if((req.method==='GET'||req.method==='HEAD')&&rawHost.startsWith('www.')){
   const apexOrigin=allowedHostToOrigin.get(rawHost.slice(4));
   if(apexOrigin){res.redirect(301,`${apexOrigin}${req.originalUrl}`);return;}
  }
  requestOrigin.enterWith(resolveValidatedOrigin(req));
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
  if(serveWeb&&!req.path.startsWith('/api'))res.set('Content-Security-Policy',contentSecurityPolicyForPath(req.path));
  const origin=req.get('origin');
  if(origin&&!allowedOrigins.has(origin)&&!extensionOrigins.has(origin??'')){res.status(403).json({error:'Origen no autorizado'});return;}
  const documentNavigation=serveWeb&&(req.method==='GET'||req.method==='HEAD')&&req.get('sec-fetch-mode')==='navigate'&&req.get('sec-fetch-dest')==='document'&&!req.path.startsWith('/api');
  // Native clients have no Origin. A foreign browser cannot send state-changing requests or read responses.
  if(req.get('sec-fetch-site')==='cross-site'&&!extensionOrigins.has(origin??'')&&!documentNavigation&&!['/auth/twitch/callback','/auth/twitch/bot/callback','/auth/google/callback'].includes(req.path)){res.status(403).json({error:'Sitio no autorizado'});return;}
  if(origin){res.set('Access-Control-Allow-Origin',origin);res.vary('Origin');res.set('Access-Control-Allow-Headers','Authorization, Content-Type, Idempotency-Key');res.set('Access-Control-Allow-Methods','GET, POST, DELETE, OPTIONS');}
  if(req.method==='OPTIONS'){res.sendStatus(204);return;}next();
 });
 app.get('/api/live/markets',(_req,res)=>liveMarkets.subscribe(res));
 app.post('/api/twitch/bot/webhook',express.raw({type:'application/json',limit:'64kb'}),async(req,res)=>{
  try{if(!Buffer.isBuffer(req.body)){res.sendStatus(400);return;}const headers=Object.fromEntries(['id','timestamp','signature','type'].map(name=>{const key=`twitch-eventsub-message-${name}`;return [key,req.get(key)??''];}));const result=await bot.webhook(headers,req.body);res.status(result.status).type('text/plain').send(result.body);}catch{res.sendStatus(400);}
 });
 if(env.PLOT_ONCHAIN_TWITCH_ENABLED==='true'){
  const eventsub=new EventSubAdapter(env.PLOT_TWITCH_EVENTSUB_SECRET??'',new TwitchProjection(documents.pool,documents.namespace));
  app.post('/api/plot/v1/twitch/eventsub',express.raw({type:'application/json',limit:'64kb'}),async(req,res)=>{
   try{if(!Buffer.isBuffer(req.body)){res.sendStatus(400);return;}
    const headers=Object.fromEntries(['id','timestamp','signature','type'].map(name=>{const key=`twitch-eventsub-message-${name}`;return [key,req.get(key)??''];}));
    const response=await eventsub.handle(headers,req.body);res.status(response.status).type('text/plain').send(response.body);
   }catch{res.sendStatus(400);}
  });
 }
 app.use(express.json({limit:'16kb'}));
 // Never mutate the legacy points ledger when PLOT is the settlement currency.
 if(env.PLOT_ONCHAIN_ENABLED==='true')app.use(['/api/points/bet','/api/points/claim','/api/streamer/markets','/api/streamer/preview','/api/streamer/action','/api/funding'],(req,res,next)=>{
  if(req.method==='GET'||req.method==='HEAD'||req.method==='OPTIONS'){next();return;}
  res.status(409).json({error:'Esta operación requiere PLOT on-chain en /app.'});
 });
 const bearer=(req:express.Request)=>req.get('authorization')?.replace(/^Bearer /,'')??'';
 const route=(fn:(req:express.Request,res:express.Response)=>Promise<unknown>|unknown)=>async(req:express.Request,res:express.Response)=>{
  try{await fn(req,res);}catch(error){res.status(error instanceof PointsSessionError?401:'code' in Object(error)?503:400).json({error:error instanceof z.ZodError?'Datos inválidos':'code' in Object(error)?'No se pudo completar la operación':(error as Error).message});}
 };
 const waitlist=new Waitlist('',documents);
 app.post(['/api/waitlist','/waitlist'],express.urlencoded({extended:false,limit:'2kb'}),async(req,res)=>{
  if(req.path==='/waitlist'&&!serveWeb){res.status(404).json({error:'Ruta no disponible'});return;}
  const native=req.path==='/waitlist'||req.is('application/x-www-form-urlencoded');
  const origin=activeOrigin();
  try{
   if(!await documents.allowRequest('waitlist',120)){res.status(429).json({error:'Demasiadas inscripciones. Intentá de nuevo en un minuto.'});return;}
   await waitlist.join(req.body?.email);
   if(native){res.redirect(303,`${origin}/waitlist-success.html`);return;}
   res.json({ok:true});
  }catch(error){
   const status=error instanceof z.ZodError?400:503;
   if(native){res.redirect(303,`${origin}/waitlist-error.html`);return;}
   res.status(status).json({error:status===400?'Ingresá un email válido.':'No pudimos guardar tu email. Intentá de nuevo.'});
  }
 });
 app.get('/live',(_req,res)=>res.json({ok:true}));
 app.get('/api/health',route(async(_req,res)=>{await documents.pool.query('SELECT 1');const heartbeat=await documents.heartbeat(),source=await documents.read('worker-status',()=>({checkedAt:0,sourceError:null as string|null}));res.json({ok:true,service:'plot-mobile',marketMode:env.POINTS_PAYMENTS_ENABLED==='true'?'offchain':'byte',network:env.POINTS_PAYMENTS_ENABLED==='true'?'offchain':'devnet',protocol:env.POINTS_PAYMENTS_ENABLED==='true'?'Puntos internos':'byte partner markets',features:env.POINTS_PAYMENTS_ENABLED==='true'?['bet','resolve','claim','deposit','withdraw']:['wallet-bet','automatic-payout'],worker:heartbeat?.active?'active':'idle',sourceError:source.sourceError??(source.checkedAt&&Date.now()-source.checkedAt>30000?'La verificación de Twitch necesita actualizarse.':null),sourceCheckedAt:source.checkedAt||null});}));
 // Every request gets a current read snapshot; all mutations lock/reload the authoritative SQL row.
 app.use(async(req,res,next)=>{
  if(serveWeb&&!req.path.startsWith('/api')&&!req.path.startsWith('/auth/')){next();return;}
  try{
   if(!await documents.allowRequest('public',1200)){res.set('Retry-After','60').status(429).json({error:'Demasiadas consultas'});return;}
   if(req.path.startsWith('/api/auth/')&&!await documents.allowRequest('auth',120)){res.set('Retry-After','60').status(429).json({error:'Demasiados accesos pendientes'});return;}
   const points=new Points('',documents);await points.load();
   const byte=new ByteService('',env.BYTE_API_KEY??'',env.BYTE_BASE_URL||undefined,fetch,documents);await byte.load();
   const mirror=new ByteTwitchMirror('',byte,new TwitchSource(points),Date.now,documents);await mirror.load();
   // Plan 2: every request Points gets the authoritative moderator revalidator (fresh query, outside locks).
   points.moderatorRevalidator=channel=>bot.freshModerators(channel.id,channel.login);
   res.locals.context={
    points,byte,mirror,
    auth:new CloudAuth(points,documents,createMemoVerifier(new Connection(process.env.SOLANA_RPC_URL?.trim()||process.env.PLOT_TEST_RPC_URL?.trim()||'https://api.devnet.solana.com','confirmed'))),
    twitch:new CloudTwitchAuth(points,documents,{clientId:env.TWITCH_CLIENT_ID??'',clientSecret:env.TWITCH_CLIENT_SECRET??'',origin:activeOrigin}),
    google:new CloudGoogleAuth(points,documents,{clientId:env.GOOGLE_CLIENT_ID??'',clientSecret:env.GOOGLE_CLIENT_SECRET,origin:activeOrigin}),
   };next();
  }catch{res.status(503).json({error:'La base de Plot no está disponible'});}
 });
 if(env.PLOT_ONCHAIN_TWITCH_ENABLED==='true')app.get('/api/plot/v1/markets',marketReadHandler(documents.pool,documents.namespace,plot?.chainMarketRead));
 if(plot?.intentsRouter)app.use('/api/plot/v1/intents',plot.intentsRouter);
 if(plot?.managedIntentsRouter)app.use('/api/plot/v1/pollar-intents',plot.managedIntentsRouter);
 if(plot)app.use('/api/plot/v1',plotRouter(plot));
 const context=(res:express.Response)=>res.locals.context as {points:Points;byte:ByteService;mirror:ByteTwitchMirror;auth:CloudAuth;twitch:CloudTwitchAuth;google:CloudGoogleAuth};
 const isTrustedOriginHeader=(req:express.Request)=>{const o=req.get('origin');return !!o&&allowedOrigins.has(o);};
 app.get('/api/auth/config',(_req,res)=>res.json({origin:activeOrigin()}));
 app.post('/api/auth/extension/start',route(async(req,res)=>{
  const i=z.object({extensionId:extensionIdSchema,state:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);
  if(req.get('origin')?.startsWith('chrome-extension://')&&req.get('origin')!==`chrome-extension://${i.extensionId}`)throw new Error('Origen de extensión inválido');
  res.json(await context(res).auth.start(i.extensionId,i.state,bearer(req)||undefined,activeOrigin()));
 }));
 app.get('/api/auth/flow/:flowId',route(async(req,res)=>res.json(await context(res).auth.context(String(req.params.flowId)))));
 app.post('/api/auth/challenge',route(async(req,res)=>{const i=z.object({address:z.string().min(32).max(44),flowId:z.string().regex(/^[a-f0-9]{64}$/).optional()}).parse(req.body);res.json(await context(res).auth.challenge(i.address,activeOrigin(),i.flowId,bearer(req)||undefined));}));
 app.post('/api/auth/verify',route(async(req,res)=>{const i=z.object({challengeId:z.string().regex(/^[a-f0-9]{64}$/),signature:z.string().max(128)}).parse(req.body);res.json(await context(res).auth.authenticate(i.challengeId,i.signature,activeOrigin()));}));
 app.post('/api/auth/pollar/challenge',route(async(_req,res)=>res.json(await context(res).auth.pollarChallenge())));
 app.post('/api/auth/pollar/verify',route(async(req,res)=>{const i=z.object({nonce:z.string().regex(/^[a-f0-9]{24}$/),signature:z.string().min(64).max(90)}).parse(req.body);res.json(await context(res).auth.pollarAuthenticate(i.nonce,i.signature));}));
 app.get('/api/pollar/config',(_req,res)=>{const publishableKey=process.env.POLLAR_PUBLISHABLE_KEY?.trim()??'';if(!publishableKey.startsWith('pub_')){res.status(503).json({error:'POLLAR_PUBLISHABLE_KEY missing'});return;}res.json({publishableKey,memoProgram:MEMO_PROGRAM.toBase58(),network:'devnet'});});
 app.post('/api/auth/extension/authorize',route(async(req,res)=>{
  if(!isTrustedOriginHeader(req))throw new Error('Vinculá la cuenta desde el panel');const i=z.object({flowId:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);res.json(await context(res).auth.authorize(i.flowId,bearer(req),activeOrigin()));
 }));
 app.post('/api/auth/extension/complete',route(async(req,res)=>{
  const i=z.object({flowId:z.string().regex(/^[a-f0-9]{64}$/),state:z.string().regex(/^[a-f0-9]{64}$/),code:z.string().regex(/^[a-f0-9]{64}$/),extensionId:extensionIdSchema}).parse(req.body);
  if(req.get('origin')&&req.get('origin')!==`chrome-extension://${i.extensionId}`)throw new Error('Origen de extensión inválido');res.json(await context(res).auth.complete(i.flowId,i.state,i.code,i.extensionId));
 }));
 const cookieSecure=new URL(config.origin).protocol==='https:';
 const cookieName='twitch_link',cookieOptions={httpOnly:true,secure:cookieSecure,sameSite:'lax' as const,path:'/',maxAge:600000};
 const cookie=(req:express.Request)=>{const value=req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName+'='))?.slice(cookieName.length+1)??'';return /^[a-f0-9]{64}$/.test(value)?value:'';};
 const googleCookieName='google_link';
 const googleCookie=(req:express.Request)=>{const value=req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(googleCookieName+'='))?.slice(googleCookieName.length+1)??'';return /^[a-f0-9]{64}$/.test(value)?value:'';};
 app.get('/api/google/config',(_req,res)=>res.json({configured:context(res).google.configured}));
 app.post('/api/google/start',route(async(req,res)=>{
  if(!isTrustedOriginHeader(req))throw new Error('Abrí el panel para conectar Google');
  const sessionToken=bearer(req)||undefined;
  if(sessionToken)context(res).points.me(sessionToken);
  const r=await context(res).google.start(sessionToken);res.cookie(googleCookieName,r.cookie,cookieOptions);res.json({url:r.url});
 }));
 app.get('/auth/google/callback',async(req,res)=>{
  const origin=activeOrigin();
  try{
   const ticket=await context(res).google.callback(typeof req.query.state==='string'?req.query.state:'',googleCookie(req),typeof req.query.code==='string'?req.query.code:undefined,req.query.error==='access_denied');
   res.redirect(`${origin}/app?google_ticket=${encodeURIComponent(ticket)}`);
  }catch{
   res.clearCookie(googleCookieName,{...cookieOptions,maxAge:undefined});
   res.redirect(`${origin}/app?google_error=${req.query.error==='access_denied'?'canceled':'failed'}`);
  }
 });
 app.post('/api/google/complete',route(async(req,res)=>{
  const i=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);
  const r=await context(res).google.complete(bearer(req)||undefined,i.ticket,googleCookie(req));
  res.clearCookie(googleCookieName,{...cookieOptions,maxAge:undefined}).json(r);
 }));
 app.post('/api/google/disconnect',route(async(req,res)=>res.json(await context(res).points.unlinkGoogle(bearer(req)))));
 app.get('/api/twitch/search',async(req,res)=>{
   const query=typeof req.query.q==='string'?req.query.q:'';
   if(!/^[a-zA-Z0-9_]{2,40}$/.test(query)){res.status(400).json({error:'Ingresá al menos dos caracteres del usuario de Twitch.'});return;}
   try{res.json({channels:await channelSearch.search(query)});}catch{res.status(503).json({error:'No pudimos consultar Twitch. Probá de nuevo.'});}
  });
 app.get('/api/twitch/config',(_req,res)=>res.json({configured:context(res).twitch.configured,origin:activeOrigin(),deployment:'supabase-unified'}));
 const botCookieName='twitch_bot';
 const botCookie=(req:express.Request)=>req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(botCookieName+'='))?.slice(botCookieName.length+1)??'';
 app.get('/api/twitch/bot/status',route(async(req,res)=>res.json(await bot.status(bearer(req)||undefined))));
 app.post('/api/twitch/bot/start',route(async(req,res)=>{
  if(!isTrustedOriginHeader(req))throw new Error('Abrí la plataforma para agregar el bot');
  if(!await documents.allowRequest('bot-auth',60)){res.status(429).json({error:'Demasiadas conexiones pendientes'});return;}
  const result=await bot.start('channel',bearer(req));res.cookie(botCookieName,result.cookie,cookieOptions).json({url:result.url});
 }));
 app.post('/api/twitch/bot/account/start',route(async(req,res)=>{
  if(!isTrustedOriginHeader(req))throw new Error('Abrí la plataforma para autorizar plotfun');
  if(!await documents.allowRequest('bot-auth',60)){res.status(429).json({error:'Demasiadas conexiones pendientes'});return;}
  const result=await bot.start('account');res.cookie(botCookieName,result.cookie,cookieOptions).json({url:result.url});
 }));
 app.get('/auth/twitch/bot/callback',async(req,res)=>{
  const origin=activeOrigin();
  try{const result=await bot.callback(typeof req.query.state==='string'?req.query.state:'',botCookie(req),typeof req.query.code==='string'?req.query.code:'',!!req.query.error);
   if(result.kind==='account'){res.clearCookie(botCookieName,{...cookieOptions,maxAge:undefined}).redirect(`${origin}/bot-setup.html?connected=1`);return;}
   res.redirect(`${origin}/app?bot_ticket=${encodeURIComponent(result.ticket)}#profile`);
  }catch{res.clearCookie(botCookieName,{...cookieOptions,maxAge:undefined}).redirect(`${origin}/app?bot_error=failed#profile`);}
 });
 app.post('/api/twitch/bot/complete',route(async(req,res)=>{const {ticket}=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);const result=await bot.complete(bearer(req),ticket,botCookie(req));res.clearCookie(botCookieName,{...cookieOptions,maxAge:undefined}).json(result);}));
 app.post('/api/twitch/bot/disable',route(async(req,res)=>res.json(await bot.disable(bearer(req)))));
 app.post('/api/twitch/start',route(async(req,res)=>{if(!isTrustedOriginHeader(req))throw new Error('Abrí el panel para conectar Twitch');const r=await context(res).twitch.start(bearer(req)||undefined);res.cookie(cookieName,r.cookie,cookieOptions);res.cookie('twitch_destination',req.body?.streamerOnboarding===true?'onboarding':'dashboard',cookieOptions);res.json({url:r.url});}));
 app.get('/auth/twitch/callback',async(req,res)=>{
  const origin=activeOrigin();
  const onboarding=req.get('cookie')?.split(';').some(v=>v.trim()==='twitch_destination=onboarding');res.clearCookie('twitch_destination',{...cookieOptions,maxAge:undefined});
  // The app is the only entry now; the cookie only records that the flow started as streamer onboarding.
  void onboarding;
  try{const ticket=await context(res).twitch.callback(typeof req.query.state==='string'?req.query.state:'',cookie(req),typeof req.query.code==='string'?req.query.code:undefined,!!req.query.error);res.redirect(`${origin}/app?twitch_ticket=${encodeURIComponent(ticket)}#profile`);}
  catch{res.clearCookie(cookieName,{...cookieOptions,maxAge:undefined}).redirect(`${origin}/app?twitch_error=${req.query.error==='access_denied'?'canceled':'failed'}#profile`);}
 });
 app.post('/api/twitch/complete',route(async(req,res)=>{const i=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);const r=await context(res).twitch.complete(bearer(req)||undefined,i.ticket,cookie(req));res.clearCookie(cookieName,{...cookieOptions,maxAge:undefined}).json(r);}));
 app.post('/api/twitch/disconnect',route(async(req,res)=>res.json(await context(res).points.unlinkTwitch(bearer(req)))));
 app.use('/api/funding',fundingRouter((_req,res)=>new Funding(context(res).points,env)));
 app.get('/api/points/me',route((req,res)=>res.json(context(res).points.me(bearer(req)))));
 if(env.PLOT_ONCHAIN_ENABLED==='true'&&plot?.twitch){
  const streamer=(req:express.Request,res:express.Response)=>{const me=context(res).points.me(bearer(req));if(!me.wallet||!me.twitch||!me.streamerChannels.includes(me.twitch.login.toLowerCase()))throw new Error('Se requiere una cuenta de streamer vinculada a Twitch y Pollar');return me as typeof me&{wallet:string;twitch:NonNullable<typeof me.twitch>};};
  app.post('/api/plot/manage/create',route(async(req,res)=>{
   const me=streamer(req,res),i=z.object({title:z.string().trim().min(1).max(140),options:z.array(z.string().trim().min(1).max(60)).min(2).max(6),durationSeconds:z.number().int().min(30).max(86400),intentId:z.string().min(8).max(120)}).strict().parse(req.body);
   const prediction='plot-'+createHash('sha256').update(JSON.stringify([me.id,i.intentId])).digest('hex'),outcomes=i.options.map((_,n)=>String(n)),labels=Object.fromEntries(outcomes.map((id,n)=>[id,i.options[n]]));
   const previous=await documents.pool.query('SELECT closes_at,timeout_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[documents.namespace,me.twitch.id,prediction]);
   const close=previous.rows[0]?.closes_at??new Date(Date.now()+i.durationSeconds*1000),timeout=previous.rows[0]?.timeout_at??new Date(close.getTime()+86400000);
   await plot.twitch!.register(me,{broadcaster:me.twitch.id,prediction,outcomes,closesAt:close.toISOString(),timeoutAt:timeout.toISOString(),title:i.title,labels});res.status(201).json({id:prediction,status:'pending_chain'});
  }));
  app.post('/api/plot/manage/action',route(async(req,res)=>{
   const me=streamer(req,res),i=z.object({prediction:z.string().regex(/^plot-[a-f0-9]{64}$/),action:z.enum(['lock','resolve','cancel']),winner:z.string().max(128).optional(),requestId:z.string().uuid()}).strict().parse(req.body);
   const market=await documents.pool.query('SELECT wallet,phase,outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[documents.namespace,me.twitch.id,i.prediction]);
   const m=market.rows[0];if(!m||m.wallet!==me.wallet)throw new Error('Mercado no autorizado');if(i.action==='resolve'&&(m.phase!=='locked'||!i.winner||!m.outcomes.includes(i.winner)))throw new Error('Cerrá el mercado y elegí una opción válida');
   await plot.twitch!.ingest({id:`streamer:${me.id}:${i.requestId}`,broadcaster:me.twitch.id,prediction:i.prediction,kind:i.action,...(i.action==='resolve'?{winner:i.winner}:{}),source:'streamer'});res.json({status:'pending_chain'});
  }));
 }
 app.post('/api/streamer/activate',route(async(req,res)=>{const result=await context(res).points.activateStreamer(bearer(req));if(env.POINTS_PAYMENTS_ENABLED!=='true')await documents.update('byte-twitch',()=>({version:1,channels:[] as string[],mirrors:{}}),state=>{if(!state.channels.includes(result.channel))state.channels.push(result.channel);});res.json(result);}));
 // Plan 2: proposals API over the per-request Points context; identity and owner evidence stay server-side.
 const proposalResolver:ProposalActorResolver={
  actor:async (req,res)=>{try{const me=context(res).points.me(bearer(req));return {accountId:me.id,twitchId:me.twitch?.id};}catch{return null;}},
  channel:async (req,res,channelId)=>{
   if(!/^[a-zA-Z0-9_]{1,40}$/.test(channelId))return null;
   // SAFETY: exportStateJson is this app's own valid JSON; a corrupt read fails closed to null.
   let snapshot:{streamers:Record<string,{channel:string;twitchId?:string;activated?:boolean}>};
   try{snapshot=JSON.parse(context(res).points.exportStateJson()) as {streamers:Record<string,{channel:string;twitchId?:string;activated?:boolean}>};}catch{return null;}
   const byTwitchId=Object.values(snapshot.streamers??{}).find(st=>st.twitchId===channelId&&st.activated===true);
   if(byTwitchId)return {id:channelId,login:byTwitchId.channel};
   const byLogin=Object.values(snapshot.streamers??{}).find(st=>st.channel===channelId.toLowerCase()&&st.activated===true);
   return byLogin?.twitchId?{id:byLogin.twitchId,login:byLogin.channel}:null;
  },
  isChannelOwner:async (_req,_res,actor,channelId)=>actor.twitchId===channelId,
 };
 app.use('/api/proposals',(req,res,next)=>{proposalsRouter({service:new ProposalService(context(res).points),resolver:proposalResolver})(req,res,next);});
 app.get('/api/streamer/console',route((req,res)=>res.json(context(res).points.streamerConsole(bearer(req)))));
 const proposalRoute=(handler:(req:express.Request,res:express.Response)=>unknown)=>async(req:express.Request,res:express.Response)=>{try{await handler(req,res);}catch(e){
  if(e instanceof PointsSessionError){res.status(401).json({error:e.message});return;}
  if(e instanceof ProposalError){res.status(e.code==='PROPOSAL_FORBIDDEN'?403:e.code==='PROPOSAL_NOT_FOUND'?404:400).json({error:e.message,code:e.code});return;}
  if(e instanceof z.ZodError){res.status(400).json({error:'Datos de la operación inválidos'});return;}
  res.status(500).json({error:(e as Error).message});
 }};
 app.post('/api/streamer/markets',proposalRoute(async(req,res)=>{
  const points=context(res).points,me=points.me(bearer(req));
  const i=z.object({channelLogin:z.string().regex(/^[a-zA-Z0-9_]{1,40}$/),title:z.string().min(1).max(140),options:z.array(z.string().min(1).max(60)).min(2).max(6),durationSeconds:z.number().int().min(30).max(86400).optional(),intentId:z.string().min(8).max(120)}).parse(req.body);
  let snapshot:{streamers:Record<string,{channel:string;twitchId?:string;activated?:boolean}>};
  try{snapshot=JSON.parse(points.exportStateJson()) as {streamers:Record<string,{channel:string;twitchId?:string;activated?:boolean}>};}catch{throw new ProposalError('PROPOSAL_NOT_FOUND','Canal desconocido.');}
  const streamer=Object.values(snapshot.streamers??{}).find(st=>st.channel===i.channelLogin.toLowerCase()&&st.activated===true);
  if(!streamer?.twitchId)throw new ProposalError('PROPOSAL_NOT_FOUND','Canal desconocido.');
  const channel={id:streamer.twitchId,login:streamer.channel};
  const caps=capabilities({accountId:me.id,twitchId:me.twitch?.id},channel,false);
  if(!caps.create)throw new ProposalError('PROPOSAL_FORBIDDEN','Solo el dueño del canal o un moderador puede publicar predicciones.');
  const market=await new ProposalService(points).createDirectly({channel,actor:{accountId:me.id,twitchId:me.twitch?.id},input:{title:i.title,options:i.options,durationSeconds:i.durationSeconds},eventId:i.intentId});
  res.status(201).json(market);
 }));
 app.post('/api/streamer/preview',route((req,res)=>{
  const i=z.object({key:z.string().max(300),winnerId:z.string().max(128).nullable()}).parse(req.body);
  res.json(context(res).points.previewSettlement(bearer(req),i.key,i.winnerId));
 }));
 app.post('/api/streamer/action',route(async(req,res)=>{
  const i=z.object({key:z.string().max(300),action:z.enum(['lock','resolve','cancel','distribute']),winnerId:z.string().max(128).optional(),requestId:z.string().uuid()}).parse(req.body);
  res.json(await context(res).points.streamerAction(bearer(req),i));
 }));
 app.get('/api/markets',(_req,res)=>res.json(context(res).points.markets()));
 app.get('/api/channels',(_req,res)=>res.json({channels:context(res).points.channels(),details:[],sourceError:null}));
 app.post('/api/points/bet',route(async(req,res)=>{
  const i=z.object({key:z.string().min(1).max(300),outcomeId:z.string().min(1).max(128),amount:z.number().int().positive().max(1_000_000),requestId:z.string().uuid()}).parse(req.body);
  res.json(await context(res).points.bet(bearer(req),i.key,i.outcomeId,i.amount,i.requestId));
 }));
 app.post('/api/points/claim',route(async(req,res)=>{
  const i=z.object({key:z.string().min(1).max(300),requestId:z.string().uuid()}).parse(req.body);
  res.json(await context(res).points.claim(bearer(req),i.key,i.requestId));
 }));
 app.post('/api/channels',route(async(req,res)=>{
  const points=context(res).points;points.me(bearer(req));
  const channel=z.string().regex(/^[a-zA-Z0-9_]{1,40}$/).parse(req.body.channel);
  await new TwitchSource(points).watch(channel);res.json({channels:points.channels()});
 }));
 app.post('/api/points/session',(_req,res)=>res.status(410).json({error:'Iniciá sesión con Twitch o Phantom'}));
 app.get('/api/mobile/channels/:channel',route(async(req,res)=>{
  const channel=twitchChannel(String(req.params.channel)),markets=(await context(res).byte.list()).filter(m=>m.notes?.channel===channel&&m.status==='open'&&m.currency==='sol'&&m.bettable&&m.closeMs>Date.now());res.json({channel,markets,checkedAt:Date.now()});
 }));
 app.post('/api/byte/twitch/watch',route(async(req,res)=>{
  const i=z.object({channel:z.string().regex(/^[a-zA-Z0-9_]{1,40}$/).transform(v=>v.toLowerCase())}).parse(req.body);
  context(res).points.me(bearer(req));
  // Do not enqueue nonexistent Twitch accounts: a bad channel otherwise poisons every worker cycle.
  if(!context(res).mirror.channels().includes(i.channel))await new TwitchSource(context(res).points).active(i.channel);
  await documents.update('byte-twitch',()=>({version:1,channels:[] as string[],mirrors:{}}),s=>{if(!s.channels.includes(i.channel))s.channels.push(i.channel);});
  res.json({channel:i.channel,predictions:context(res).mirror.snapshot(i.channel)});
 }));
 app.use('/api/byte',(req,res,next)=>{const {byte,points,mirror}=context(res);return byteRouter(byte,points,'',config.environment,config.extensionId,mirror)(req,res,next);});
 if(serveWeb){
  const appHtml=existsSync(resolve(webRoot,'app.html'))?'app.html':'index.html';
  app.get(['/onboarding','/onboarding.html'],(req,res)=>{
   const query=req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'';
   res.redirect(302,`/app${query}`);
  });
  app.get(['/s/:platform/:login','/join/:platform/:login'],(req,res)=>{
   const platform=String(req.params.platform),login=String(req.params.login);
   if(platform.toLowerCase()!=='twitch'||!/^[a-zA-Z0-9_]{1,40}$/.test(login)){res.sendStatus(404);return;}
   res.redirect(302,`/app?channel=${encodeURIComponent(login.toLowerCase())}#markets`);
  });
  app.get('/overlay/:platform/:login',(_req,res)=>res.sendFile('streamer.html',{root:webRoot}));
  app.get(['/','/landing','/landing.html'],(_req,res)=>{res.set('Referrer-Policy','same-origin');res.sendFile('landing.html',{root:webRoot});});
  app.get('/wallet.html',(_req,res)=>res.redirect('/app#balance'));
  app.get('/byte',(_req,res)=>res.sendFile('byte.html',{root:webRoot}));
  app.get(['/app','/app.html'],(_req,res)=>res.sendFile(env.MARKET_MODE==='byte'&&env.POINTS_PAYMENTS_ENABLED!=='true'?'byte.html':appHtml,{root:webRoot}));
  app.use(express.static(webRoot,{index:false}));
 }
 app.use((_req,res)=>res.status(404).json({error:'Ruta no disponible'}));
 app.use((_error:Error,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(400).json({error:'Solicitud inválida'}));
 return app;
}
