import {AsyncLocalStorage} from 'node:async_hooks';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {SessionError} from '../identity.js';
import {Accounts} from './accounts.js';
import {contentSecurityPolicyForPath} from '../content-security-policy.js';
import {Waitlist} from '../waitlist.js';
import {TwitchAvatars,TwitchChannelSearch} from '../twitch-search.js';
import {TwitchStream} from '../twitch-stream.js';
import express from 'express';
import {z} from 'zod';
import {Database} from './database.js';
import {CloudAuth} from './auth.js';
import {createCrossmintSessionVerifier,crossmintConfig} from '../crossmint-session.js';
import {CloudGoogleAuth} from './google-auth.js';
import {CloudTwitchAuth} from './twitch-auth.js';
import {CloudTwitchBot} from './twitch-bot.js';
import {cloudConfig} from './config.js';
import {providerRouter} from './provider-router.js';
import type {MarketStreamHub} from './market-stream.js';
import {MarketProviders} from '../markets/registry.js';
import type {MarketProvider} from '../markets/provider.js';
import {EventSubAdapter} from './plot/twitch-adapter.js';
import {TwitchProjection,advanceTwitchMarket} from './plot/twitch.js';
import {createMarketInput,registerMarket} from './create-market.js';
import type {LolCreationSources} from './lol-creation.js';
import {lolOperatorRouter} from './lol-operator-router.js';
import {tradingRouter} from './trading-router.js';
import {TradingChannels,type TradingSources} from './trading-channels.js';
import {TradingChat} from './trading-chat.js';
import {TradingContextService} from './trading-context.js';
import {CoinGeckoClient} from '../coingecko/client.js';
import {Analytics,marketFact,reportMarketCreated} from './analytics.js';
import {requestLimits,type RequestLimits} from './request-limits.js';
import {cacheConfig} from './config-cache.js';
import {REVALIDATE,staticCacheControl} from './static-cache.js';
import {workerHealth} from './worker-health.js';
import {anonymousIdSchema,parseIntentEvent,type FactEvents} from '../analytics/events.js';
import {solDaysLeft} from './plot/sol-balance-alert.js';
/** Worker status, markets created 5 min to 24 h ago with no stored provider view, and the latest SOL balance per wallet. Always one row. */
const HEALTH_STATUS_SQL=`SELECT status.checked_at,status.source_error,
 (SELECT jsonb_build_object('error',alert.source_error,'checkedAt',alert.checked_at)
   FROM plot_private.worker_status alert
   WHERE alert.namespace=$1 AND alert.worker='byte_account' AND alert.checked_at>=now()-interval '10 minutes') AS byte_account_alert,
 (SELECT count(*)::int FROM plot_private.plot_twitch_markets market
   LEFT JOIN plot_private.plot_market_views views ON views.namespace=market.namespace AND views.broadcaster=market.broadcaster AND views.prediction=market.prediction
   WHERE market.namespace=$1 AND market.created_at>=now()-interval '24 hours' AND market.created_at<now()-interval '5 minutes' AND views.view IS NULL) AS unlinked,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('role',latest.wallet,'lamports',latest.lamports::text,'thresholdLamports',latest.threshold_lamports::text,
   'burnLamportsPerDay',latest.burn_lamports_per_day::text,'low',latest.low,'checkedAt',latest.observed_at))
  FROM (SELECT DISTINCT ON (wallet) wallet,lamports,threshold_lamports,burn_lamports_per_day,low,observed_at
   FROM plot_private.plot_sol_balance_samples WHERE namespace=$1 ORDER BY wallet,observed_at DESC) latest),'[]'::jsonb) AS sol_balances
FROM (SELECT 1) one LEFT JOIN plot_private.worker_status status ON status.namespace=$1 AND status.worker='markets'`;
type SolBalanceHealthRow={role:'resolver'|'payment'|'sponsor';lamports:string;thresholdLamports:string;burnLamportsPerDay:string|null;low:boolean;checkedAt:string};
function healthSolBalances(rows:SolBalanceHealthRow[]){
 return Object.fromEntries(rows.map(row=>[row.role,{
  lamports:row.lamports,
  thresholdLamports:row.thresholdLamports,
  burnLamportsPerDay:row.burnLamportsPerDay,
  low:row.low,
  daysLeft:solDaysLeft(BigInt(row.lamports),row.burnLamportsPerDay===null?null:BigInt(row.burnLamportsPerDay)),
  checkedAt:new Date(row.checkedAt).toISOString(),
 }]));
}
export function cloudApp(documents:Database,env:NodeJS.ProcessEnv=process.env,markets?:MarketProvider|MarketProviders,options:{lolSources?:LolCreationSources;tradingSources?:Partial<TradingSources>;stream?:Pick<TwitchStream,'game'>;analytics?:Analytics;requestLimits?:RequestLimits;/** The market streams, so the entrypoint can end them on shutdown. */marketStreams?:MarketStreamHub}={}){
 const analytics=options.analytics??new Analytics();
 const limits=options.requestLimits??requestLimits();
 const tooMany=(res:express.Response,retryAfter:number,error:string)=>{res.set('Retry-After',String(retryAfter)).status(429).json({error});};
 const providers=markets instanceof MarketProviders?markets:markets?new MarketProviders(markets):undefined;
 const plot=providers?.current;
 const walletProvider=providers?.plot??plot;
 const config=cloudConfig(env),app=express(),channelSearch=new TwitchChannelSearch(),avatars=new TwitchAvatars(),stream=options.stream??new TwitchStream(),accounts=new Accounts(documents);app.disable('x-powered-by');app.set('trust proxy',false);
 // Built once per app: the verifier caches Crossmint's JWKS across requests.
 const crossmint=crossmintConfig(env),crossmintVerifier=crossmint?createCrossmintSessionVerifier(crossmint):undefined;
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
 // Trading channels (#181) are hackathon work: with the flag off nothing is mounted, every path answers 404 and the config says nothing.
 const tradingEnabled=env.PLOT_TRADING_ENABLED==='true';
 // One CoinGecko client for the trading routes and the chat bot's !coin (#185), so they share its rate limit.
 const tradingSources=tradingEnabled?{...options.tradingSources,coingecko:options.tradingSources?.coingecko??new CoinGeckoClient()}:undefined;
 const tradingChat=tradingSources&&new TradingChat(documents,{channels:new TradingChannels(documents,tradingSources),context:new TradingContextService(tradingSources.coingecko)});
 const bot=new CloudTwitchBot(documents,{clientId:env.TWITCH_CLIENT_ID??'',clientSecret:env.TWITCH_CLIENT_SECRET??'',origin:activeOrigin,webhookOrigin:config.botWebhookOrigin??activeOrigin,trading:tradingChat});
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
  if(origin&&!allowedOrigins.has(origin)){res.status(403).json({error:'Origin not allowed'});return;}
  const documentNavigation=serveWeb&&(req.method==='GET'||req.method==='HEAD')&&req.get('sec-fetch-mode')==='navigate'&&req.get('sec-fetch-dest')==='document'&&!req.path.startsWith('/api');
  // Native clients have no Origin. A foreign browser cannot send state-changing requests or read responses.
  if(req.get('sec-fetch-site')==='cross-site'&&!documentNavigation&&!['/auth/twitch/callback','/auth/twitch/bot/callback','/auth/google/callback'].includes(req.path)){res.status(403).json({error:'Site not allowed'});return;}
  if(origin){res.set('Access-Control-Allow-Origin',origin);res.vary('Origin');res.set('Access-Control-Allow-Headers','Authorization, Content-Type, Idempotency-Key');res.set('Access-Control-Allow-Methods','GET, POST, DELETE, OPTIONS');}
  if(req.method==='OPTIONS'){res.sendStatus(204);return;}next();
 });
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
 const bearer=(req:express.Request)=>req.get('authorization')?.replace(/^Bearer /,'')??'';
 const route=(fn:(req:express.Request,res:express.Response)=>Promise<unknown>|unknown)=>async(req:express.Request,res:express.Response)=>{
  try{await fn(req,res);}catch(error){res.status(error instanceof SessionError?401:'code' in Object(error)?503:400).json({error:error instanceof z.ZodError?'Invalid data':'code' in Object(error)?'Could not complete the operation':(error as Error).message});}
 };
 const waitlist=new Waitlist(documents);
 app.post(['/api/waitlist','/waitlist'],express.urlencoded({extended:false,limit:'2kb'}),async(req,res)=>{
  if(req.path==='/waitlist'&&!serveWeb){res.status(404).json({error:'Route not available'});return;}
  const native=req.path==='/waitlist'||req.is('application/x-www-form-urlencoded');
  const origin=activeOrigin();
  try{
   const decision=limits.take('waitlist');if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many sign-ups. Try again in a minute.');return;}
   const joined=await waitlist.join(req.body?.email),visitor=anonymousIdSchema.safeParse(req.body?.anonymousId);
   if(joined)analytics.fact('waitlist_joined',{},{person:visitor.success?visitor.data:undefined});
   if(native){res.redirect(303,`${origin}/waitlist-success.html`);return;}
   res.json({ok:true});
  }catch(error){
   const status=error instanceof z.ZodError?400:503;
   if(native){res.redirect(303,`${origin}/waitlist-error.html`);return;}
   res.status(status).json({error:status===400?'Enter a valid email.':'We could not save your email. Try again.'});
  }
 });
 // Before the shared request limit: product events have their own, so they can never use up the app's.
 app.post('/api/events',async(req,res)=>{
  let input;
  try{input=parseIntentEvent(req.body);}catch{res.status(400).json({error:'Invalid event'});return;}
  if(analytics.enabled)try{
   if(limits.take('events').allowed){
    const token=bearer(req),account=token?await accounts.me(token).catch(()=>undefined):undefined;
    analytics.intent(input.event,input.properties,{anonymousId:input.anonymousId,account});
   }
  }catch{/* A lost event is never the viewer's problem. */}
  res.sendStatus(204);
 });
 app.get('/live',(_req,res)=>res.json({ok:true}));
 app.get('/api/health',route(async(_req,res)=>{
  const {worker}=await workerHealth(documents,env),{rows}=await documents.query(HEALTH_STATUS_SQL,[documents.namespace]);
  const solBalances=healthSolBalances((rows[0]?.sol_balances??[]) as SolBalanceHealthRow[]);
  res.json({ok:true,service:'plot-mobile',marketMode:'plot',network:'devnet',protocol:'PLOT',worker,sourceError:rows[0]?.source_error??null,sourceCheckedAt:rows[0]?.checked_at??null,unlinkedMarkets:rows[0]?.unlinked??0,byteAccountAlert:rows[0]?.byte_account_alert??null,solBalanceAlert:Object.values(solBalances).some(wallet=>wallet.low),solBalances});
 }));
 const auth=new CloudAuth(accounts,documents,crossmintVerifier),twitch=new CloudTwitchAuth(accounts,documents,{clientId:env.TWITCH_CLIENT_ID??'',clientSecret:env.TWITCH_CLIENT_SECRET??'',origin:activeOrigin}),google=new CloudGoogleAuth(accounts,documents,{clientId:env.GOOGLE_CLIENT_ID??'',clientSecret:env.GOOGLE_CLIENT_SECRET,origin:activeOrigin});
 app.use((req,res,next)=>{
  // Express routes ignore case, so the limit must too: /API/... would otherwise skip it.
  const path=req.path.toLowerCase(),limited=path.startsWith('/api/')||path.startsWith('/auth/');
  const staticConfig=req.method==='GET'&&(path.endsWith('/config')||path==='/api/plot/v1/packages');
  if(!limited||staticConfig){next();return;}
  const decision=limits.take(path.startsWith('/api/auth/')||path.startsWith('/auth/')?'auth':'public');
  if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many requests. Try again in a minute.');return;}next();
 });
 if(providers)app.use('/api/plot/v1',providerRouter(providers,documents,accounts,{marketStreams:options.marketStreams,trading:tradingEnabled}));
 const context=(_res:express.Response)=>({points:accounts,auth,twitch,google});
 /** Records the first sign-in of an account; linking a provider to an existing one is not a new account. */
 const signedIn=<T,>(result:T,method:FactEvents['account_created']['method'])=>{
  const login=result as {created?:boolean;account?:{id:string}};
  if(login.created&&login.account)analytics.fact('account_created',{method},{person:login.account.id,operation:login.account.id});
  return result;
 };
 const isTrustedOriginHeader=(req:express.Request)=>{const o=req.get('origin');return !!o&&allowedOrigins.has(o);};
 app.get('/api/auth/config',(_req,res)=>{const body={origin:activeOrigin()};cacheConfig(res,'private').json(body);});
 app.post('/api/auth/challenge',route(async(req,res)=>{const i=z.object({address:z.string().min(32).max(44)}).parse(req.body);res.json(await context(res).auth.challenge(i.address,activeOrigin(),bearer(req)||undefined));}));
 app.post('/api/auth/verify',route(async(req,res)=>{const i=z.object({challengeId:z.string().regex(/^[a-f0-9]{64}$/),signature:z.string().max(128)}).parse(req.body);res.json(signedIn(await context(res).auth.authenticate(i.challengeId,i.signature,activeOrigin()),'phantom'));}));
 app.post('/api/auth/crossmint/session',route(async(req,res)=>{const i=z.object({jwt:z.string().min(20).max(8192)}).parse(req.body);res.json(signedIn(await context(res).auth.crossmintSession(i.jwt),'crossmint'));}));
 app.post('/api/onramp/orders',route(async(req,res)=>{if(!walletProvider)throw new Error('Provider unavailable');const input=z.object({package:z.string(),receiptEmail:z.string().max(254)}).parse(req.body),account=await accounts.me(bearer(req));if(!account.wallet)throw new Error('Wallet required');res.json(await walletProvider.onramp(account.wallet,input));}));
 // Buy USDC by card: the purchase of a provider whose asset is USDC (Byte). Whole USDC from 1 to 500.
 app.post('/api/onramp/usdc',route(async(req,res)=>{if(!walletProvider?.buyUsdc)throw new Error('Provider unavailable');const input=z.object({units:z.string().regex(/^[1-9][0-9]{0,2}000000$/),receiptEmail:z.string().max(254)}).strict().parse(req.body),units=BigInt(input.units);if(units>500_000_000n)throw new Error('Amount too large');const account=await accounts.me(bearer(req));if(!account.wallet||account.isStreamer)throw new Error('Wallet required');res.json(await walletProvider.buyUsdc(account.wallet,input.receiptEmail,units));}));
 app.get('/api/managed-wallet/usdc-balance',route(async(req,res)=>{const account=await accounts.me(bearer(req));if(!walletProvider||!account.wallet)throw new Error('Wallet required');res.json({units:await walletProvider.paymentBalance(account.wallet)});}));
 app.get('/api/managed-wallet/blockhash',route(async(_req,res)=>{if(!walletProvider)throw new Error('Provider unavailable');res.json(await walletProvider.blockhash());}));
 app.get('/api/managed-wallet/config',route((_req,res)=>{if(!walletProvider){res.status(503).json({error:'Provider unavailable'});return;}const body=walletProvider.managedWalletConfig();cacheConfig(res,'public').json(body);}));
 const cookieSecure=new URL(config.origin).protocol==='https:';
 const cookieName='twitch_link',cookieOptions={httpOnly:true,secure:cookieSecure,sameSite:'lax' as const,path:'/',maxAge:600000};
 const cookie=(req:express.Request)=>{const value=req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName+'='))?.slice(cookieName.length+1)??'';return /^[a-f0-9]{64}$/.test(value)?value:'';};
 const googleCookieName='google_link';
 const googleCookie=(req:express.Request)=>{const value=req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(googleCookieName+'='))?.slice(googleCookieName.length+1)??'';return /^[a-f0-9]{64}$/.test(value)?value:'';};
 app.get('/api/google/config',(_req,res)=>{const body={configured:context(res).google.configured};cacheConfig(res,'public').json(body);});
 app.post('/api/google/start',route(async(req,res)=>{
  if(!isTrustedOriginHeader(req))throw new Error('Open the app to connect Google');
  const sessionToken=bearer(req)||undefined;
  if(sessionToken)await context(res).points.me(sessionToken);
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
  const r=signedIn(await context(res).google.complete(bearer(req)||undefined,i.ticket,googleCookie(req)),'google');
  res.clearCookie(googleCookieName,{...cookieOptions,maxAge:undefined}).json(r);
 }));
 app.post('/api/google/disconnect',route(async(req,res)=>res.json(await context(res).points.unlinkGoogle(bearer(req)))));
 app.get('/api/twitch/search',async(req,res)=>{
   const query=typeof req.query.q==='string'?req.query.q:'';
   if(!/^[a-zA-Z0-9_]{2,40}$/.test(query)){res.status(400).json({error:'Enter at least two characters of the Twitch username.'});return;}
   try{res.json({channels:await channelSearch.search(query)});}catch{res.status(503).json({error:'We could not reach Twitch. Try again.'});}
  });
 // Profile pictures for market cards: ?logins=a,b (up to 50). Public, cached by the browser for an hour.
 app.get('/api/twitch/avatars',async(req,res)=>{
   const logins=typeof req.query.logins==='string'?req.query.logins.split(','):[];
   if(!logins.length||logins.length>50||!logins.every(login=>/^[a-zA-Z0-9_]{1,40}$/.test(login))){res.status(400).json({error:'Invalid logins'});return;}
   try{const found=await avatars.lookup(logins);res.set('Cache-Control','public, max-age=3600').json({avatars:found});}catch{res.status(503).json({error:'Avatars unavailable'});}
  });
 app.get('/api/twitch/config',(_req,res)=>{const body={configured:context(res).twitch.configured,origin:activeOrigin(),deployment:'supabase-unified'};cacheConfig(res,'private').json(body);});
 const botCookieName='twitch_bot';
 const botCookie=(req:express.Request)=>req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(botCookieName+'='))?.slice(botCookieName.length+1)??'';
 app.get('/api/twitch/bot/status',route(async(req,res)=>res.json(await bot.status(bearer(req)||undefined))));
 app.post('/api/twitch/bot/start',route(async(req,res)=>{
  if(!isTrustedOriginHeader(req))throw new Error('Open the app to add the bot');
  const decision=limits.take('bot-auth');if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many pending connections');return;}
  const result=await bot.start('channel',bearer(req));res.cookie(botCookieName,result.cookie,cookieOptions).json({url:result.url});
 }));
 app.post('/api/twitch/bot/account/start',route(async(req,res)=>{
  if(!isTrustedOriginHeader(req))throw new Error('Open the app to authorize plotfun');
  const decision=limits.take('bot-auth');if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many pending connections');return;}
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
 app.post('/api/twitch/start',route(async(req,res)=>{if(!isTrustedOriginHeader(req))throw new Error('Open the app to connect Twitch');const r=await context(res).twitch.start(bearer(req)||undefined);res.cookie(cookieName,r.cookie,cookieOptions);res.cookie('twitch_destination',req.body?.streamerOnboarding===true?'onboarding':'dashboard',cookieOptions);res.json({url:r.url});}));
 app.get('/auth/twitch/callback',async(req,res)=>{
  const origin=activeOrigin();
  const onboarding=req.get('cookie')?.split(';').some(v=>v.trim()==='twitch_destination=onboarding');res.clearCookie('twitch_destination',{...cookieOptions,maxAge:undefined});
  // The app is the only entry now; the cookie only records that the flow started as streamer onboarding.
  void onboarding;
  try{const ticket=await context(res).twitch.callback(typeof req.query.state==='string'?req.query.state:'',cookie(req),typeof req.query.code==='string'?req.query.code:undefined,!!req.query.error);res.redirect(`${origin}/app?twitch_ticket=${encodeURIComponent(ticket)}#profile`);}
  catch{res.clearCookie(cookieName,{...cookieOptions,maxAge:undefined}).redirect(`${origin}/app?twitch_error=${req.query.error==='access_denied'?'canceled':'failed'}#profile`);}
 });
 app.post('/api/twitch/complete',route(async(req,res)=>{const i=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);const r=signedIn(await context(res).twitch.complete(bearer(req)||undefined,i.ticket,cookie(req)),'twitch');res.clearCookie(cookieName,{...cookieOptions,maxAge:undefined}).json(r);}));
 app.post('/api/twitch/disconnect',route(async(req,res)=>res.json(await context(res).points.unlinkTwitch(bearer(req)))));
 app.post('/api/account/logout',route(async(req,res)=>{await accounts.logout(bearer(req));res.json({ok:true});}));
 app.post('/api/account/sessions/close-others',route(async(req,res)=>res.json({closed:await accounts.logoutOthers(bearer(req))})));
 app.get(['/api/account/me','/api/points/me'],route(async(req,res)=>res.json(await accounts.me(bearer(req)))));
 if(plot&&providers){
  const projection=new TwitchProjection(documents.pool,documents.namespace,plot.config.id);
  // Send the market's next chain operation within the request instead of waiting for the worker's next cycle.
  // A failure or a slow RPC only falls back to the worker, which retries from the same durable reservation.
  const advance=async(broadcaster:string,prediction:string)=>{
   let timer:NodeJS.Timeout|undefined;
   try{return await Promise.race([advanceTwitchMarket(documents.pool,documents.namespace,id=>providers.get(id).lifecycle,broadcaster,prediction,Date.now(),(market,result)=>analytics.fact('market_settled',{...marketFact(market),result},{operation:`${market.broadcaster}:${market.prediction}`})),new Promise<'waiting'>(resolve=>{timer=setTimeout(()=>resolve('waiting'),10_000);})]);}
   catch{console.error('PLOT market advance unavailable; the worker retries');return 'waiting' as const;}
   finally{clearTimeout(timer);}
  };
  const streamer=async(req:express.Request,res:express.Response)=>{const {points}=context(res),me=await points.me(bearer(req));if(!me.wallet||!me.twitch||(await points.streamerChannel(me.twitch.id))?.id!==me.twitch.id)throw new Error('A streamer account linked to Twitch and a wallet is required');return me as typeof me&{wallet:string;twitch:NonNullable<typeof me.twitch>};};
  app.post('/api/plot/manage/create',route(async(req,res)=>{
   const me=await streamer(req,res),i=createMarketInput.parse(req.body);
   const prediction=await registerMarket(documents,me,i,Date.now(),plot.config.id,await stream.game(me.twitch));
   void reportMarketCreated(analytics,documents,me.twitch.id,prediction,'streamer');
   res.status(201).json({id:prediction,status:'pending_chain',chain:await advance(me.twitch.id,prediction)});
  }));
  app.post('/api/plot/manage/action',route(async(req,res)=>{
   const me=await streamer(req,res),i=z.object({prediction:z.string().regex(/^plot-[a-f0-9]{64}$/),action:z.enum(['lock','resolve','cancel']),winner:z.string().max(128).optional(),requestId:z.string().uuid()}).strict().parse(req.body);
   const market=await documents.pool.query('SELECT wallet,phase,outcomes,operator_managed FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[documents.namespace,me.twitch.id,i.prediction]);
   const m=market.rows[0];if(!m||m.operator_managed||m.wallet!==me.wallet)throw new Error('Market not allowed');if(i.action==='resolve'&&(m.phase!=='locked'||!i.winner||!m.outcomes.includes(i.winner)))throw new Error('Close the market and pick a valid option');
   await projection.ingest({id:`streamer:${me.id}:${i.requestId}`,broadcaster:me.twitch.id,prediction:i.prediction,kind:i.action,...(i.action==='resolve'?{winner:i.winner}:{}),source:'streamer'});res.json({status:'pending_chain',chain:await advance(me.twitch.id,i.prediction)});
  }));
 }
 if(plot&&env.PLOT_LOL_CREATION_ENABLED==='true'&&env.PLOT_LOL_OPERATOR_PASSWORD){
  app.use('/api/lol',lolOperatorRouter(documents,env.PLOT_LOL_OPERATOR_PASSWORD,options.lolSources,new URL(config.origin).protocol==='https:',env,plot.config.id,analytics));
 }
 if(tradingEnabled)app.use('/api/trading',tradingRouter(documents,accounts,{operatorPassword:env.PLOT_LOL_OPERATOR_PASSWORD,secure:new URL(config.origin).protocol==='https:',sources:tradingSources}));
 app.get('/api/channels',route(async(_req,res)=>res.json({channels:await accounts.channels(),details:[],sourceError:null})));
 app.post('/api/channels',route(async(req,res)=>{await accounts.me(bearer(req));const channel=z.string().regex(/^[a-zA-Z0-9_]{1,40}$/).parse(req.body.channel);res.json({channels:await accounts.watch(channel)});}));
 if(serveWeb){
  const appHtml=existsSync(resolve(webRoot,'app.html'))?'app.html':'index.html';
  app.get(['/onboarding','/onboarding.html'],(req,res)=>{
   res.set('Cache-Control',REVALIDATE);
   const query=req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'';
   res.redirect(302,`/app${query}`);
  });
  app.get(['/s/:platform/:login','/join/:platform/:login'],(req,res)=>{
   res.set('Cache-Control',REVALIDATE);
   const platform=String(req.params.platform),login=String(req.params.login);
   if(platform.toLowerCase()!=='twitch'||!/^[a-zA-Z0-9_]{1,40}$/.test(login)){res.sendStatus(404);return;}
   res.redirect(302,`/app?channel=${encodeURIComponent(login.toLowerCase())}#markets`);
  });
  app.get(['/operador/lol','/operador/lol/'],(_req,res)=>{res.set('Cache-Control',REVALIDATE);res.sendFile('operador/lol/index.html',{root:webRoot});});
  if(tradingEnabled)app.get(['/operador/trading','/operador/trading/'],(_req,res)=>{res.set('Cache-Control',REVALIDATE);res.sendFile('operador/trading/index.html',{root:webRoot});});
  else app.use('/operador/trading',(_req,res)=>{res.status(404).json({error:'Route not available'});});
  app.get('/overlay/:platform/:login',(_req,res)=>{res.set('Cache-Control',REVALIDATE);res.sendFile('streamer.html',{root:webRoot});});
  app.get(['/','/landing','/landing.html'],(_req,res)=>{res.set({'Referrer-Policy':'same-origin','Cache-Control':REVALIDATE});res.sendFile('landing.html',{root:webRoot});});
  app.get('/wallet.html',(_req,res)=>{res.set('Cache-Control',REVALIDATE);res.redirect('/app#balance');});
  app.get('/byte',(_req,res)=>{res.set('Cache-Control',REVALIDATE);res.redirect(302,'/app');});
  app.get(['/app','/app.html'],(_req,res)=>{res.set('Cache-Control',REVALIDATE);res.sendFile(appHtml,{root:webRoot});});
  app.use(express.static(webRoot,{index:false,setHeaders:res=>res.set('Cache-Control',staticCacheControl(res.req.path))}));
 }
 app.use((_req,res)=>res.status(404).json({error:'Route not available'}));
 app.use((_error:Error,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(400).json({error:'Invalid request'}));
 return app;
}
