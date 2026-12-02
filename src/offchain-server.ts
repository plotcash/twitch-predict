import {Funding} from './funding.js';
import {fundingRouter} from './funding-router.js';
import {PointsSessionError} from './points-identity.js';
import {LocalDocuments} from './local-documents.js';
import {CloudTwitchBot} from './cloud/twitch-bot.js';
import {trustedLocalHostname} from './local-origin.js';
import {EventEmitter} from 'node:events';
import {TwitchChannelSearch} from './twitch-search.js';
import {contentSecurityPolicyForPath} from './content-security-policy.js';
import express from 'express';
import {AsyncLocalStorage} from 'node:async_hooks';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {Auth} from './auth.js';
import {createCrossmintSessionVerifier,crossmintConfig} from './crossmint-session.js';
import {createOnrampOrder,usdcBalanceUnits} from './cloud/plot/onramp.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from './plot/packages.js';
import {Connection} from '@solana/web3.js';
import {Waitlist} from './waitlist.js';
import {TwitchAuth} from './twitch-auth.js';
import {GoogleAuth} from './google-auth.js';
import { Points } from './points.js';
import { TwitchSource } from './twitch-source.js';
import {LolMarkets} from './lol/lol-markets.js';
import {OpggLiveGame} from './lol/opgg-live.js';
import {OpggMcpClient} from './lol/opgg-mcp.js';
import {OpggSummonerSearch} from './lol/opgg-search.js';
import {Lolpros} from './lol/lolpros.js';
import {ChampionVision} from './lol/champion-vision.js';
import {TwitchStream} from './twitch-stream.js';
import {proposalsRouter, type ProposalActorResolver} from './proposals-router.js';
import {ProposalService} from './proposals-service.js';
import {ProposalError} from './proposals.js';
import {capabilities} from './market-contract.js';
import { demoPrediction } from './mirror.js';
import { predictionSchema } from './prediction.js';
import {ByteTwitchMirror} from './byte-twitch.js';
import {ByteService} from './byte.js';
import {byteRouter} from './byte-router.js';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const directory=resolve(process.env.DATA_DIR??`${root}/data`);
await mkdir(directory,{recursive:true,mode:0o700});
try{await writeFile(`${directory}/bridge-token`,randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
const token=(await readFile(`${directory}/bridge-token`,'utf8')).trim();
const points=new Points(directory);await points.load();const funding=new Funding(points);const source=new TwitchSource(points);
// Managed-wallet transactions take their blockhash from this RPC (devnet unless configured).
const solanaRpc=new Connection(process.env.SOLANA_RPC_URL?.trim()||'https://api.devnet.solana.com','confirmed');
const crossmint=crossmintConfig();
const auth=new Auth(points,undefined,crossmint?createCrossmintSessionVerifier(crossmint):undefined);
const marketEvents=new EventEmitter();marketEvents.setMaxListeners(0);
const byte=new ByteService(directory,process.env.BYTE_API_KEY??'',process.env.BYTE_BASE_URL||undefined,fetch,undefined,()=>marketEvents.emit('markets'));await byte.load();
const byteMirror=new ByteTwitchMirror(directory,byte,source,Date.now,undefined,()=>marketEvents.emit('markets'));await byteMirror.load();
const channelSearch=new TwitchChannelSearch();
// LoL POC: automatic point markets for linked streamers, resolved from OP.GG (LOL_MARKETS=off disables polling).
const opgg=new OpggMcpClient({clientApp:'plot-lol-poc/0.1'});
// Account search and live verification (operator only). The AI hint is optional: OPENCODE_API_KEY (OpenCode Go).
const vision=process.env.OPENCODE_API_KEY?new ChampionVision({apiKey:process.env.OPENCODE_API_KEY,model:process.env.LOL_VISION_MODEL,minProbability:process.env.LOL_VISION_MIN_PROBABILITY?Number(process.env.LOL_VISION_MIN_PROBABILITY):undefined}):undefined;
const lol=new LolMarkets(directory,{live:new OpggLiveGame(),history:opgg,profiles:opgg,search:new OpggSummonerSearch(),lolpros:new Lolpros(),stream:new TwitchStream(),...(vision?{vision}:{}),
 verificationSecret:createHash('sha256').update(`lol-verification:${token}`).digest('hex'),publish:p=>points.accept(p)});await lol.load();
const waitlist=new Waitlist(directory);await waitlist.load();
// Plan 2 (session 2): proposal service over the shared Points aggregate; the bot derives viewer !plot crear here.
const proposals=new ProposalService(points);

const pointsPaymentsEnabled=process.env.POINTS_PAYMENTS_ENABLED==='true';
// MARKET_MODE only changes server behavior (Byte partner markets on devnet), never which UI is served.
// `byte` is the former name of `devnet`.
const byteMode=['devnet','byte'].includes(process.env.MARKET_MODE??'')&&!pointsPaymentsEnabled;
const app=express();app.disable('x-powered-by');app.set('trust proxy','loopback');
app.use((req,res,next)=>{
  const trustedHost=(name:string)=>trustedLocalHostname(name,process.env.AUTH_ORIGIN);
  if(!trustedHost(req.hostname)){res.status(403).json({error:'Untrusted host'});return;}
  // A request that already passed the host guard defines the public origin for its Twitch redirect_uri.
  // Behind a TLS proxy the socket protocol is http, so prefer the forwarded scheme when present.
  const forwarded=String(req.get('x-forwarded-proto')??'').split(',')[0].trim();
  const scheme=forwarded==='https'||forwarded==='http'?forwarded:req.protocol;
  const host=req.get('host')??'';
  if(host){requestOrigin.enterWith(`${scheme}://${host}`);}
  const origin=req.headers.origin;
  // The portless proxy rewrites Host to its backend address, so validate the origin's hostname against
  // the same trusted set instead of comparing it to req.hostname.
  let originUrl:URL|undefined;
  if(origin)try{originUrl=new URL(origin);}catch{res.status(403).json({error:'Origen inválido'});return;}
  if(originUrl&&(!['http:','https:'].includes(originUrl.protocol)||!trustedHost(originUrl.hostname))){res.status(403).json({error:'Untrusted origin'});return;}
  // A local POC with anonymous points: never allow a foreign website to create accounts or place bets.
  const documentNavigation=req.method==='GET'&&req.get('sec-fetch-mode')==='navigate'&&req.get('sec-fetch-dest')==='document'&&!req.path.startsWith('/api');
  if(req.get('sec-fetch-site')==='cross-site'&&!documentNavigation){res.status(403).json({error:'Untrusted site'});return;}
  res.set('Referrer-Policy','no-referrer');res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');
  res.set('Content-Security-Policy',contentSecurityPolicyForPath(req.path));next();
});
app.post('/api/twitch/bot/webhook',express.raw({type:'application/json',limit:'64kb'}),async(req,res)=>{
  try{if(!Buffer.isBuffer(req.body)){res.sendStatus(400);return;}const headers=Object.fromEntries(['id','timestamp','signature','type'].map(name=>{const key=`twitch-eventsub-message-${name}`;return [key,req.get(key)??''];}));const result=await bot.webhook(headers,req.body);res.status(result.status).type('text/plain').send(result.body);}catch{res.sendStatus(400);}
});
app.use(express.json({limit:'16kb'}));
const route=(handler:(req:express.Request,res:express.Response)=>unknown)=>async(req:express.Request,res:express.Response)=>{try{await handler(req,res);}catch(e){res.status(e instanceof PointsSessionError?401:400).json({error:e instanceof z.ZodError?'Datos de la operación inválidos':(e as Error).message});}};
// Public signup collects only an email and never exposes the stored list.
app.post(['/api/waitlist','/waitlist'],express.urlencoded({extended:false,limit:'2kb'}),async(req,res)=>{
  const native=req.path==='/waitlist';
  try{
    await waitlist.join(req.body?.email);
    if(native){res.redirect(303,'/waitlist-success.html');return;}
    res.status(200).json({ok:true});
  }catch(error){
    const status=error instanceof z.ZodError?400:503;
    if(native){res.status(status).sendFile('waitlist-error.html',{root:`${root}/public`});return;}
    res.status(status).json({error:status===400?'Ingresá un email válido.':'No pudimos guardar tu email. Intentá de nuevo.'});
  }
});
const bearer=(req:express.Request)=>req.get('authorization')?.replace(/^Bearer /,'')??'';
app.get('/api/live/markets',(req,res)=>{
  if(marketEvents.listenerCount('markets')>=100){res.status(503).set('Retry-After','5').end();return;}
  res.status(200).set({'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','Connection':'keep-alive'});res.flushHeaders();
  const changed=()=>{if(!res.destroyed)res.write('event: markets\ndata: {}\n\n');};marketEvents.on('markets',changed);res.write('retry: 5000\nevent: ready\ndata: {}\n\n');
  const heartbeat=setInterval(()=>res.write(': heartbeat\n\n'),15000);heartbeat.unref();res.on('close',()=>{clearInterval(heartbeat);marketEvents.off('markets',changed);});
});
app.get('/api/health',(_req,res)=>res.json({ok:true,marketMode:byteMode?'byte':'offchain',network:byteMode?'devnet':'offchain',protocol:byteMode?'byte partner markets':'Puntos internos',features:byteMode?['wallet-bet','resolve','automatic-payout']:['bet','resolve','claim'],sourceError:source.lastError}));
app.get('/api/markets',(_req,res)=>res.json(points.markets()));
app.get('/api/channels',(_req,res)=>res.json({channels:points.channels(),details:source.channels(),sourceError:source.lastError}));
app.get('/api/pair',(req,res)=>{if(req.get('sec-fetch-site')!=='same-origin'){res.status(403).json({error:'Open the dashboard to pair'});return;}res.json({token});});
const appOrigin=(req:express.Request)=>`${req.protocol}://${req.get('host')}`;
const twitchOrigin=process.env.AUTH_ORIGIN??`http://twitch-predict.localhost:${process.env.PORTLESS_PORT??1356}`;
// The Twitch redirect_uri must match the host the operator is actually using. It used to be frozen from
// AUTH_ORIGIN at startup, so a server reached on another host advertised a stale callback and Twitch
// answered redirect_mismatch. Resolve it per request instead (AsyncLocalStorage carries the host), while
// still ignoring foreign Host headers: only an already-trusted host can override the configured origin.
const requestOrigin=new AsyncLocalStorage<string>();
const resolveTwitchOrigin=()=>requestOrigin.getStore()??twitchOrigin;
// Any request that survived the global trusted-host guard may start OAuth; the redirect_uri is built from
// that same host, so it always matches what the operator sees instead of a value frozen at startup.
const trustedRequestOrigin=(req:express.Request)=>appOrigin(req)===resolveTwitchOrigin();
const twitchAuth=new TwitchAuth(points,{clientId:process.env.TWITCH_CLIENT_ID??'',clientSecret:process.env.TWITCH_CLIENT_SECRET??'',origin:resolveTwitchOrigin});
const cookieName='twitch_link';
const linkCookie=(req:express.Request)=>{const raw=req.get('cookie')?.split(';').map(c=>c.trim()).find(c=>c.startsWith(`${cookieName}=`))?.slice(cookieName.length+1)??'';return /^[a-f0-9]{64}$/.test(raw)?raw:'';};
const cookieOptions={httpOnly:true,secure:new URL(twitchOrigin).protocol==='https:',sameSite:'lax' as const,path:'/',maxAge:10*60_000};
const googleAuth=new GoogleAuth(points,{clientId:process.env.GOOGLE_CLIENT_ID??'',clientSecret:process.env.GOOGLE_CLIENT_SECRET,origin:resolveTwitchOrigin});
const googleCookieName='google_link';
const googleLinkCookie=(req:express.Request)=>{const raw=req.get('cookie')?.split(';').map(c=>c.trim()).find(c=>c.startsWith(`${googleCookieName}=`))?.slice(googleCookieName.length+1)??'';return /^[a-f0-9]{64}$/.test(raw)?raw:'';};
app.get('/api/google/config',(_req,res)=>res.json({configured:googleAuth.configured}));
app.post('/api/google/start',route((req,res)=>{
  if(!trustedRequestOrigin(req))throw new Error('Abrí el panel seguro para conectar Google');
  const sessionToken=bearer(req)||undefined;
  if(sessionToken)points.me(sessionToken);
  const result=googleAuth.start(sessionToken);res.cookie(googleCookieName,result.cookie,cookieOptions);res.json({url:result.url});
}));
app.get('/auth/google/callback',async(req,res)=>{
  if(!trustedRequestOrigin(req)){res.status(400).send('Origen de conexión inválido');return;}
  try{
    const state=typeof req.query.state==='string'?req.query.state:'';
    const ticket=await googleAuth.callback(state,googleLinkCookie(req),typeof req.query.code==='string'?req.query.code:undefined,req.query.error==='access_denied');
    res.redirect(`/app?google_ticket=${encodeURIComponent(ticket)}`);
  }catch{
    res.clearCookie(googleCookieName,{...cookieOptions,maxAge:undefined});const error=req.query.error==='access_denied'?'canceled':'failed';
    res.redirect(`/app?google_error=${error}`);
  }
});
app.post('/api/google/complete',route(async(req,res)=>{
  const {ticket}=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);
  const result=await googleAuth.complete(bearer(req)||undefined,ticket,googleLinkCookie(req));res.clearCookie(googleCookieName,{...cookieOptions,maxAge:undefined});res.json(result);
}));
app.post('/api/google/disconnect',route(async(req,res)=>res.json(await points.unlinkGoogle(bearer(req)))));
app.get('/api/twitch/search',async(req,res)=>{
  const query=typeof req.query.q==='string'?req.query.q:'';
  if(!/^[a-zA-Z0-9_]{2,40}$/.test(query)){res.status(400).json({error:'Ingresá al menos dos caracteres del usuario de Twitch.'});return;}
  try{res.json({channels:await channelSearch.search(query)});}catch{res.status(503).json({error:'No pudimos consultar Twitch. Probá de nuevo.'});}
 });
app.get('/api/twitch/config',(req,res)=>res.json({configured:twitchAuth.configured,origin:resolveTwitchOrigin(),
  // Build marker so a cached bundle or a stale deployment is visible instead of guesswork.
  deployment:'plan2-dynamic-origin',resolveOriginFor:appOrigin(req)}));
const bot=new CloudTwitchBot(new LocalDocuments(directory),{clientId:process.env.TWITCH_CLIENT_ID??'',clientSecret:process.env.TWITCH_CLIENT_SECRET??'',origin:resolveTwitchOrigin,webhookOrigin:process.env.TWITCH_BOT_WEBHOOK_ORIGIN??resolveTwitchOrigin},fetch,Date.now,points);
const proposalsForBot={
  submit:async(args:{channel:{id:string;login:string};actor:{accountId:string;twitchId:string};origin:'chat';intentId:string;input:{title:string;options:string[]}})=>{
    const proposal=await proposals.submit({channel:args.channel,actor:args.actor,origin:'chat',intentId:args.intentId,input:args.input});
    return {id:proposal.id,shortId:proposal.shortId,text:`Propuesta ${proposal.shortId} enviada al streamer; pendiente de aprobación.`};
  },
  accountForTwitch:async(twitchId:string)=>points.accountForTwitch(twitchId),
};
bot.mountProposals(proposalsForBot);
// HTTP publication revalidates moderator evidence authoritatively before opening the Points
// transaction: a fresh Twitch query runs outside the row lock, outage denies moderator publish.
points.moderatorRevalidator=(channel)=>bot.freshModerators(channel.id,channel.login);
const botCookieName='twitch_bot';
const botCookie=(req:express.Request)=>req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(botCookieName+'='))?.slice(botCookieName.length+1)??'';
app.get('/api/twitch/bot/status',route(async(req,res)=>res.json(await bot.status(bearer(req)||undefined))));
const botStart=(kind:'channel'|'account')=>route(async(req,res)=>{
  if(req.get('origin')!==resolveTwitchOrigin())throw new Error('Abrí la plataforma para autorizar el bot');
  const result=await bot.start(kind,bearer(req));res.cookie(botCookieName,result.cookie,cookieOptions).json({url:result.url});
});
app.post('/api/twitch/bot/start',botStart('channel'));
app.post('/api/twitch/bot/account/start',botStart('account'));
app.get('/auth/twitch/bot/callback',async(req,res)=>{
  try{const result=await bot.callback(typeof req.query.state==='string'?req.query.state:'',botCookie(req),typeof req.query.code==='string'?req.query.code:'',!!req.query.error);
    if(result.kind==='account'){res.clearCookie(botCookieName,{...cookieOptions,maxAge:undefined}).redirect(`${twitchOrigin}/bot-setup.html?connected=1`);return;}
    res.redirect(`${twitchOrigin}/app?bot_ticket=${encodeURIComponent(result.ticket)}#profile`);
  }catch{res.clearCookie(botCookieName,{...cookieOptions,maxAge:undefined}).redirect(`${twitchOrigin}/app?bot_error=failed#profile`);}
});
app.post('/api/twitch/bot/complete',route(async(req,res)=>{const {ticket}=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);const result=await bot.complete(bearer(req),ticket,botCookie(req));res.clearCookie(botCookieName,{...cookieOptions,maxAge:undefined}).json(result);}));
app.post('/api/twitch/bot/disable',route(async(req,res)=>res.json(await bot.disable(bearer(req)))));

app.post('/api/twitch/start',route((req,res)=>{
  if(!trustedRequestOrigin(req))throw new Error('Abrí el panel seguro para conectar Twitch');
  // Without a session this is a Twitch-first login; with one it links the provider to the existing account.
  const sessionToken=bearer(req)||undefined;
  if(sessionToken)points.me(sessionToken);
  const result=twitchAuth.start(sessionToken);res.cookie(cookieName,result.cookie,cookieOptions);res.cookie('twitch_destination',req.body?.streamerOnboarding===true?'onboarding':'dashboard',cookieOptions);res.json({url:result.url});
}));
app.get('/auth/twitch/callback',async(req,res)=>{
  if(!trustedRequestOrigin(req)){res.status(400).send('Origen de conexión inválido');return;}
  const onboarding=req.get('cookie')?.split(';').some(v=>v.trim()==='twitch_destination=onboarding');res.clearCookie('twitch_destination',{...cookieOptions,maxAge:undefined});
  // The app is the only entry now; the cookie only records that the flow started as streamer onboarding.
  void onboarding;
  try{
    const state=typeof req.query.state==='string'?req.query.state:'';
    const ticket=await twitchAuth.callback(state,linkCookie(req),typeof req.query.code==='string'?req.query.code:undefined,!!req.query.error);
    res.redirect(`/app?twitch_ticket=${encodeURIComponent(ticket)}#profile`);
  }catch(e){
    // Log the OAuth failure server-side (the redirect target stays a fixed internal path).
    console.error('TWITCH_CALLBACK_FAILED:',String((e as Error).message??'').replace(/[^A-Za-z0-9 :.,_-]/g,'').slice(0,140));
    res.clearCookie(cookieName,{...cookieOptions,maxAge:undefined});
    // Failure lands on a constant internal path; only a fixed enum token is appended.
    const error=req.query.error==='access_denied'?'canceled':'failed';
    if(onboarding){res.redirect(`/app?twitch_error=${error}#profile`);return;}
    res.redirect(`/app?twitch_error=${error}#profile`);
  }
});
app.post('/api/twitch/complete',route(async(req,res)=>{
  const {ticket}=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);
  // Login completions carry no session token; link completions must match the session that started the flow.
  const result=await twitchAuth.complete(bearer(req)||undefined,ticket,linkCookie(req));res.clearCookie(cookieName,{...cookieOptions,maxAge:undefined});
  res.json(result);
}));
app.post('/api/twitch/disconnect',route(async(req,res)=>res.json(await points.unlinkTwitch(bearer(req)))));
app.get('/api/auth/config',(req,res)=>res.json({origin:process.env.AUTH_ORIGIN??appOrigin(req)}));
app.post('/api/auth/challenge',route((req,res)=>{
  const i=z.object({address:z.string().min(32).max(44)}).parse(req.body);
  res.json(auth.challenge(i.address,appOrigin(req),bearer(req)||undefined));
}));
app.post('/api/auth/verify',route(async(req,res)=>{
  const i=z.object({challengeId:z.string().regex(/^[a-f0-9]{64}$/),signature:z.string().max(128)}).parse(req.body);
  res.json(await auth.authenticate(i.challengeId,i.signature,appOrigin(req)));
}));
// Crossmint: a verified session JWT maps to the user's smart wallet; the client never names it.
app.post('/api/auth/crossmint/session',route(async(req,res)=>{
  const i=z.object({jwt:z.string().min(20).max(8192)}).parse(req.body);
  res.json(await auth.crossmintSession(i.jwt));
}));
app.post('/api/onramp/orders',route(async(req,res)=>{
  if(!crossmint){res.status(503).json({error:'Crossmint is not configured'});return;}
  const i=z.object({package:z.enum(Object.keys(PLOT_PACKAGES) as [NewPlotPackageId,...NewPlotPackageId[]]),receiptEmail:z.string().max(254)}).parse(req.body);
  const me=points.me(bearer(req));if(!me.wallet)throw new Error('Necesitás una wallet vinculada para cargar saldo.');
  res.json(await createOnrampOrder(crossmint,{wallet:me.wallet,package:i.package,receiptEmail:i.receiptEmail,balanceUnits:await usdcBalanceUnits(solanaRpc,me.wallet)}));
}));
app.get('/api/managed-wallet/usdc-balance',route(async(req,res)=>{const me=points.me(bearer(req));if(!me.wallet)throw new Error('Necesitás una wallet vinculada.');res.set('Cache-Control','no-store').json({units:String(await usdcBalanceUnits(solanaRpc,me.wallet))});}));
app.get('/api/managed-wallet/blockhash',route(async(_req,res)=>{
  if(!crossmint){res.status(503).json({error:'Crossmint is not configured'});return;}
  const {blockhash,lastValidBlockHeight}=await solanaRpc.getLatestBlockhash('confirmed');
  res.set('Cache-Control','no-store').json({blockhash,lastValidBlockHeight});
}));
app.get('/api/managed-wallet/config',(_req,res)=>{
  if(!crossmint){res.status(503).json({error:'Crossmint is not configured'});return;}
  res.json({provider:'crossmint',clientApiKey:crossmint.clientApiKey,environment:crossmint.environment,chain:'solana',network:'devnet'});
});
app.post('/api/points/session',(_req,res)=>res.status(410).json({error:'Iniciá sesión con Twitch o Phantom'}));
// Plan 2: proposals API (session 2). Mounted beside /api/points/me: same bearer session, identity resolved
// server-side from the linked account; owner evidence via capabilities() inside the aggregate, never from the body.
const proposalResolver:ProposalActorResolver={
  actor:async (req,_res)=>{try{const me=points.me(bearer(req));return {accountId:me.id,twitchId:me.twitch?.id};}catch{return null;}},
  channel:async (_req,_res,channelId)=>{
   return points.streamerChannel(channelId);
  },
  isChannelOwner:async (_req,_res,actor,channelId)=>actor.twitchId===channelId,
};
app.use('/api/proposals',proposalsRouter({service:proposals,resolver:proposalResolver}));
app.use('/api/funding',fundingRouter(()=>funding));
app.get('/api/points/me',route((req,res)=>res.json(points.me(bearer(req)))));
app.get('/api/streamer/console',route((req,res)=>res.json(points.streamerConsole(bearer(req)))));
// Plan 2 (contract POST /api/streamer/markets): owner/mod direct creation through the same aggregate
// transaction as acceptance. eventId comes from the client intent id; capabilities re-validated inside.
const proposalRoute=(handler:(req:express.Request,res:express.Response)=>unknown)=>async(req:express.Request,res:express.Response)=>{try{await handler(req,res);}catch(e){
  if(e instanceof ProposalError){res.status(e.code==='PROPOSAL_FORBIDDEN'?403:e.code==='PROPOSAL_NOT_FOUND'?404:400).json({error:e.message,code:e.code});return;}
  if(e instanceof z.ZodError){res.status(400).json({error:'Datos de la operación inválidos'});return;}
  res.status(500).json({error:(e as Error).message});
}};
app.post('/api/streamer/markets',proposalRoute(async(req,res)=>{
  const me=points.me(bearer(req));
  const i=z.object({channelLogin:z.string().regex(/^[a-zA-Z0-9_]{1,40}$/),title:z.string().min(1).max(140),options:z.array(z.string().min(1).max(60)).min(2).max(6),durationSeconds:z.number().int().min(30).max(86400).optional(),intentId:z.string().min(8).max(120)}).parse(req.body);
  const channel=points.streamerChannel(i.channelLogin);
  if(!channel)throw new ProposalError('PROPOSAL_NOT_FOUND','Canal desconocido.');
  const caps=capabilities({accountId:me.id,twitchId:me.twitch?.id},channel,false);
  if(!caps.create)throw new ProposalError('PROPOSAL_FORBIDDEN','Solo el dueño del canal o un moderador puede publicar predicciones.');
  const market=await proposals.createDirectly({channel,actor:{accountId:me.id,twitchId:me.twitch?.id},input:{title:i.title,options:i.options,durationSeconds:i.durationSeconds},eventId:i.intentId});
  res.status(201).json(market);
}));
app.post('/api/streamer/preview',route((req,res)=>{
  const i=z.object({key:z.string().max(300),winnerId:z.string().max(128).nullable()}).parse(req.body);
  res.json(points.previewSettlement(bearer(req),i.key,i.winnerId));
}));
app.post('/api/streamer/action',route(async(req,res)=>{
  const i=z.object({key:z.string().max(300),action:z.enum(['lock','resolve','cancel','distribute']),winnerId:z.string().max(128).optional(),requestId:z.string().uuid()}).parse(req.body);
  res.json(await points.streamerAction(bearer(req),i));
}));
const betInput=z.object({key:z.string().min(1).max(300),outcomeId:z.string().min(1).max(128),amount:z.number().int().positive().max(1_000_000),requestId:z.string().uuid()});
app.post('/api/points/bet',route(async(req,res)=>{const i=betInput.parse(req.body);res.json(await points.bet(bearer(req),i.key,i.outcomeId,i.amount,i.requestId));}));
const claimInput=z.object({key:z.string().min(1).max(300),requestId:z.string().uuid()});
app.post('/api/points/claim',route(async(req,res)=>{const i=claimInput.parse(req.body);res.json(await points.claim(bearer(req),i.key,i.requestId));}));
app.use('/api/byte',byteRouter(byte,points,token,process.env,byteMirror));
app.use('/api',(req,res,next)=>{const given=Buffer.from(bearer(req));const expected=Buffer.from(token);if(given.length!==expected.length||!timingSafeEqual(given,expected)){res.status(401).json({error:'Bridge pairing required'});return;}next();});
app.post('/api/operator/streamers',route(async(req,res)=>{
  if(req.get('sec-fetch-site')!=='same-origin'||req.get('origin')!==appOrigin(req))throw new Error('La asignación se hace desde el panel del operador local');
  const i=z.object({channel:z.string().regex(/^[a-zA-Z0-9_]{1,40}$/),wallet:z.string().min(32).max(44)}).parse(req.body);
  res.json(await points.assignStreamer(i.channel,i.wallet));
}));
app.post('/api/predictions',route(async(req,res)=>{
  const input=predictionSchema.parse(req.body);
  // The consumer cannot choose a live result or inject an arbitrary prediction.
  const verified=await source.prediction(input.id,input.channel);
  const market=await points.accept(verified);await points.watch(verified.channel);res.status(202).json(market);
}));
app.post('/api/channels',route(async(req,res)=>{const channel=z.string().regex(/^[a-zA-Z0-9_]{1,40}$/).parse(req.body.channel);await source.watch(channel);res.json({channels:points.channels(),details:source.channels(),sourceError:source.lastError});}));
app.delete('/api/channels/:channel',route(async(req,res)=>res.json({channels:await points.unwatch(String(req.params.channel))})));
app.post('/api/demo',route(async(_req,res)=>res.status(201).json(await points.accept(demoPrediction(),true))));
app.post('/api/demo/resolve',route(async(req,res)=>{const input=z.object({key:z.string().max(300),winnerId:z.string().max(128).nullable()}).parse(req.body);res.json(await points.demoResolve(input.key,input.winnerId));}));
app.get('/api/lol/links',(_req,res)=>res.json({links:lol.links()}));
// Operator-only (bridge token): streamers are linked by us, not by viewers.
app.post('/api/lol/lookup',route(async(req,res)=>res.json(await lol.lookup(req.body))));
app.post('/api/lol/search',route(async(req,res)=>res.json(await lol.search(req.body))));
app.post('/api/lol/verify',route(async(req,res)=>res.json(await lol.verify(req.body))));
app.post('/api/lol/links',route(async(req,res)=>res.status(201).json(await lol.saveLink(req.body))));
app.delete('/api/lol/links/:channel',route(async(req,res)=>res.json({removed:await lol.unlink(String(req.params.channel))})));
app.post('/api/lol/links/:channel/auto-open',route(async(req,res)=>res.json(await lol.setAutoOpen(String(req.params.channel),z.object({autoOpen:z.boolean()}).parse(req.body).autoOpen))));
app.post('/api/lol/links/:channel/:action',route(async(req,res)=>{const action=z.enum(['open','lock','cancel']).parse(req.params.action);const link=await lol.operate(String(req.params.channel),action);marketEvents.emit('markets');res.json(link);}));
app.post('/api/lol/tick',route(async(_req,res)=>{await lol.tick();marketEvents.emit('markets');res.json({links:lol.links()});}));
app.post('/api/sync',route(async(_req,res)=>{await source.sync();res.json({ok:true,sourceError:source.lastError});}));
// The app is the only entry: every legacy /onboarding*.html URL lands on the app too.
app.get(['/onboarding','/onboarding.html'],(req,res)=>{
  if(process.env.AUTH_ORIGIN&&!trustedRequestOrigin(req)){res.redirect(`${resolveTwitchOrigin()}${req.originalUrl}`);return;}
  const query=req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'';
  res.redirect(302,`/app${query}`);
});
// Public streamer pages: the bot, QR codes and search all target /s/twitch/:login.
app.get(['/s/:platform/:login','/join/:platform/:login'],(req,res)=>{
  const platform=String(req.params.platform),login=String(req.params.login);
  if(platform.toLowerCase()!=='twitch'||!/^[a-zA-Z0-9_]{1,40}$/.test(login)){res.sendStatus(404);return;}
  res.redirect(302,`/app?channel=${encodeURIComponent(login.toLowerCase())}#markets`);
});
app.get('/overlay/:platform/:login',(_req,res)=>res.sendFile('streamer.html',{root:`${root}/public`}));
// Named .localhost hosts need HTTPS for Phantom's injected provider.
app.get(['/app', '/app.html', '/wallet.html'],(req,res,next)=>{
  const origin=process.env.AUTH_ORIGIN;
  if((byteMode||pointsPaymentsEnabled)&&origin?.startsWith('https://')&&appOrigin(req)!==origin){res.redirect(`${origin}${req.originalUrl}`);return;}
  next();
});
// Native form POSTs need the same-origin referrer policy to retain their Origin.
app.get(['/','/landing','/landing.html'],(_req,res)=>{res.set('Referrer-Policy','same-origin');res.sendFile('landing.html',{root:`${root}/public`});});
app.get('/wallet.html',(_req,res)=>res.redirect('/app#balance'));
app.get(['/operador/lol','/operador/lol/'],(_req,res)=>{res.set('Referrer-Policy','same-origin');res.sendFile('lol-operator.html',{root:`${root}/public`});});
// The former Byte page is gone; keep old links working, as vercel.json does.
app.get(['/byte','/byte.html'],(_req,res)=>res.redirect(301,'/app'));
app.get(['/app','/app.html'],(_req,res)=>res.sendFile('index.html',{root:`${root}/public`}));
app.use(express.static(`${root}/public`));
const server=app.listen(Number(process.env.PORT??3000),'127.0.0.1',async()=>{
  console.log('Prediction Mirror ready (centralized offchain points).');
  const port=(server.address() as {port:number}).port;
  await writeFile(`${directory}/runtime-port`,String(port),{mode:0o600});
  if(process.env.AUTH_PROXY_STATE_DIR)try{await promisify(execFile)('portless',['alias',process.env.AUTH_PROXY_NAME??'twitch-predict',String(port),'--force'],{env:{...process.env,PORTLESS_STATE_DIR:process.env.AUTH_PROXY_STATE_DIR,PORTLESS_PORT:'1357',PORTLESS_HTTPS:'1'}});}catch(e){console.error('Could not refresh auth HTTPS alias:',(e as Error).message);}
});
const sync=async()=>{await source.sync();if(!pointsPaymentsEnabled)await byteMirror.sync(points.streamerLogins());};
let syncingBot=false;
const botTimer=setInterval(()=>{if(syncingBot)return;syncingBot=true;void bot.sync(channel=>byteMirror.snapshot(channel)).catch(()=>console.error('Twitch bot sync failed')).finally(()=>{syncingBot=false;});},5000);botTimer.unref();
const lolTimer=process.env.LOL_MARKETS==='off'?undefined:setInterval(()=>{void lol.tick().then(()=>marketEvents.emit('markets')).catch(e=>console.error('LoL sync failed:',(e as Error).message));},Number(process.env.LOL_POLL_MS??20000));lolTimer?.unref();
const timer=setInterval(()=>{void sync().catch(e=>console.error('Twitch sync failed:',(e as Error).message));},5000);timer.unref();
void sync().catch(e=>console.error('Initial Twitch sync failed:',(e as Error).message));
process.on('SIGTERM',()=>{clearInterval(timer);clearInterval(lolTimer);clearInterval(botTimer);server.close();});
