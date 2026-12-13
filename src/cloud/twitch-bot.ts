import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {joinPath} from '../public-paths.js';
import {Accounts,tokenHash} from './accounts.js';
import {OAuthFlows} from './oauth-flows.js';
import type {Database} from './database.js';
import type {ChatAnnouncement,TradingChat} from './trading-chat.js';
type Origin=string|(()=>string);
/** `trading`: the `!coin` command and trading announcements (#185), only while PLOT_TRADING_ENABLED is on. */
type Config={clientId:string;clientSecret:string;origin:Origin;webhookOrigin?:Origin;login?:string;trading?:TradingChat};
type Channel={id:string;login:string;epoch:string};
type Bot={id:string;login:string;clientId:string};
type Subscription={id:string;status:string;type:string;condition:{broadcaster_user_id?:string;user_id?:string};transport:{method:string;callback?:string}};
export type ChatMarket={id:string;title:string};
const nonce=()=>randomBytes(32).toString('hex');
const equal=(left:string,right:string)=>{const first=Buffer.from(left),second=Buffer.from(right);return first.length===second.length&&timingSafeEqual(first,second);};
const tidy=(value:string)=>value.replace(/[\r\n\t]/g,' ').replace(/\s+/g,' ').trim();
const botScopes=['user:read:chat','user:write:chat','user:bot'];
/** Helix error bodies carry only a status and a message (never a token), so the reason can be logged. */
const twitchError=async(response:Response)=>{const message=await response.json().then(body=>typeof body?.message==='string'?tidy(body.message).slice(0,200):'',()=>'');return message?`: ${message}`:'';};
export class CloudTwitchBot {
 private accounts:Accounts;private flows:OAuthFlows;
 private appToken?:{value:string;expires:number};private discovery?:Promise<void>;private nextDiscovery=0;private commands=new Set<Promise<void>>();
 constructor(private database:Database,private config:Config,private request:typeof fetch=fetch,private now=Date.now){this.accounts=new Accounts(database);this.flows=new OAuthFlows(database,'twitch-bot');}
 private channelUrl(login:string){return `${this.resolve(this.config.origin)}${joinPath('twitch',login)}`;}
 private get namespace(){return this.database.namespace;}
 get configured(){return !!this.config.clientId&&!!this.config.clientSecret;}
 private resolve(source:Origin){return typeof source==='function'?source():source;}
 get callbackUrl(){return `${this.resolve(this.config.origin)}/auth/twitch/bot/callback`;}
 get webhookUrl(){return `${this.resolve(this.config.webhookOrigin??this.config.origin)}/api/twitch/bot/webhook`;}
 private get secret(){return createHmac('sha256',this.config.clientSecret).update('plot-eventsub-webhook-v1').digest('hex');}
 private async savedBot():Promise<Bot|undefined>{const {rows}=await this.database.query('SELECT bot_id AS id,login,client_id AS "clientId" FROM plot_private.bot_authorizations WHERE namespace=$1',[this.namespace]);return rows[0] as Bot|undefined;}
 private async saveBot(bot:Bot){await this.database.query(`INSERT INTO plot_private.bot_authorizations(namespace,bot_id,login,client_id) VALUES($1,$2,$3,$4) ON CONFLICT(namespace) DO UPDATE SET bot_id=excluded.bot_id,login=excluded.login,client_id=excluded.client_id,authorized_at=now()`,[this.namespace,bot.id,bot.login,bot.clientId]);}
 private async botAuthorization(){
  const existing=await this.savedBot();if(!this.configured||existing?.clientId===this.config.clientId)return existing;
  if(!this.discovery&&this.now()>=this.nextDiscovery){this.nextDiscovery=this.now()+60000;this.discovery=(async()=>{
   const login=(this.config.login??'plotfun').toLowerCase();
   const users=z.object({data:z.array(z.object({id:z.string().regex(/^\d+$/),login:z.string()}))}).parse(await this.api(`users?login=${encodeURIComponent(login)}`));
   const user=users.data.find(item=>item.login.toLowerCase()===login);if(!user)return;
   const grants=z.object({data:z.array(z.object({user_id:z.string(),has_authorized:z.boolean(),scopes:z.array(z.string())}))}).parse(await this.api(`authorization/users?user_id=${user.id}`));
   if(grants.data.some(grant=>grant.user_id===user.id&&grant.has_authorized&&botScopes.every(scope=>grant.scopes.includes(scope))))await this.saveBot({...user,clientId:this.config.clientId});
  })().finally(()=>{this.discovery=undefined;});}
  await this.discovery;return this.savedBot();
 }
 async status(token?:string){
  const bot=await this.botAuthorization(),available=bot?.clientId===this.config.clientId;
  if(!token)return {configured:this.configured,available,login:this.config.login??'plotfun'};
  const own=await this.accounts.botState(token);
  const {rows}=await this.database.query('SELECT phase,checked_at,error FROM plot_private.bot_channels WHERE namespace=$1 AND channel_id=$2',[this.namespace,own.twitch?.id??'']);
  const channel=rows[0],fresh=channel&&this.now()-channel.checked_at.getTime()<90000;
  return {configured:this.configured,available,login:this.config.login??'plotfun',enabled:own.enabled,channel:own.twitch?.login??null,phase:!own.enabled?'disabled':!available?'unavailable':fresh?channel.phase:'connecting',error:own.enabled?channel?.error??null:null};
 }
 async start(kind:'account'|'channel',token?:string){
  if(!this.configured)throw new Error('Twitch is not configured yet');
  const account=kind==='channel'?await this.accounts.me(token??''):null;
  if(account&&(!account.twitch||!account.isStreamer))throw new Error('A linked streamer account is required');
  const state=nonce(),cookie=nonce();
  await this.flows.save(state,'flow',{kind,cookieHash:tokenHash(cookie),expires:this.now()+600000,accountId:account?.id,wallet:account?.wallet??undefined,twitchId:account?.twitch?.id});
  const url=new URL('https://id.twitch.tv/oauth2/authorize');
  url.search=new URLSearchParams({client_id:this.config.clientId,redirect_uri:this.callbackUrl,response_type:'code',scope:kind==='account'?botScopes.join(' '):'channel:bot moderation:read',state,force_verify:'true'}).toString();return {url:url.href,cookie};
 }
 async callback(state:string,cookie:string,code:string,denied=false){
  const flow=await this.flows.consume(state,'flow',cookie);
  if(denied||!code||code.length>2048)throw new Error('Authorization canceled');
  const response=await this.request('https://id.twitch.tv/oauth2/token',{method:'POST',body:new URLSearchParams({client_id:this.config.clientId,client_secret:this.config.clientSecret,grant_type:'authorization_code',redirect_uri:this.callbackUrl,code}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Twitch rejected the authorization');
  const tokens=z.object({access_token:z.string().min(1)}).parse(await response.json());
  const validation=await this.request('https://id.twitch.tv/oauth2/validate',{headers:{Authorization:`OAuth ${tokens.access_token}`},signal:AbortSignal.timeout(10000)});
  if(!validation.ok)throw new Error('Twitch could not validate the permission');
  const user=z.object({client_id:z.string(),user_id:z.string().regex(/^\d+$/),login:z.string(),scopes:z.array(z.string()),expires_in:z.number().positive()}).parse(await validation.json());
  const scopes=flow.kind==='account'?botScopes:['channel:bot','moderation:read'];
  if(user.client_id!==this.config.clientId||!scopes.every(scope=>user.scopes.includes(scope)))throw new Error('Twitch did not grant the required permissions');
  if(flow.kind==='account'){
   if(user.login.toLowerCase()!==(this.config.login??'plotfun').toLowerCase())throw new Error('Sign in with the bot account');
   await this.saveBot({id:user.user_id,login:user.login,clientId:this.config.clientId});return {kind:'account' as const};
  }
  if(user.user_id!==flow.twitchId)throw new Error('Authorize the same channel you linked to your account');
  const ticket=nonce();await this.flows.save(ticket,'ticket',{...flow,twitchId:user.user_id,expires:this.now()+300000});return {kind:'channel' as const,ticket};
 }
 complete(token:string,ticket:string,cookie:string){return this.database.transaction(async()=>{
  const pending=await this.flows.consume(ticket,'ticket',cookie),account=await this.accounts.me(token);
  if(account.id!==pending.accountId||pending.wallet&&pending.wallet!==account.wallet||account.twitch?.id!==pending.twitchId)throw new Error('The account changed while connecting');
  return this.accounts.setBotEnabled(token,true,{accountId:account.id,twitchId:pending.twitchId!});
 });}
 disable(token:string){return this.accounts.setBotEnabled(token,false);}
 verify(headers:Record<string,string>,body:Buffer){
  const id=headers['twitch-eventsub-message-id']??'',stamp=headers['twitch-eventsub-message-timestamp']??'';
  if(!this.configured||!id||id.length>256||!Number.isFinite(Date.parse(stamp))||Math.abs(this.now()-Date.parse(stamp))>600000)return false;
  return equal('sha256='+createHmac('sha256',this.secret).update(id+stamp).update(body).digest('hex'),headers['twitch-eventsub-message-signature']??'');
 }
 private async channelStatus(id:string,phase:string,error:string|null=null){await this.database.query(`INSERT INTO plot_private.bot_channels(namespace,channel_id,phase,error) VALUES($1,$2,$3,$4) ON CONFLICT(namespace,channel_id) DO UPDATE SET phase=excluded.phase,error=excluded.error,checked_at=now()`,[this.namespace,id,phase,error]);}
 private async enqueue(channel:Channel,id:string,message:string){await this.database.query('INSERT INTO plot_private.bot_deliveries(namespace,id,channel_id,epoch,message) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[this.namespace,id,channel.id,channel.epoch,[...tidy(message)].slice(0,500).join('')]);}
 /** Builds the message only when its id was never queued, so an announcement already sent costs no CoinGecko call. */
 private async enqueueOnce(channel:Channel,announcement:ChatAnnouncement){
  const {rowCount}=await this.database.query('SELECT 1 FROM plot_private.bot_deliveries WHERE namespace=$1 AND id=$2',[this.namespace,announcement.id]);
  if(!rowCount)await this.enqueue(channel,announcement.id,await announcement.message());
 }
 /** `!coin` answers after the webhook returned: a search can take several CoinGecko calls and Twitch wants a reply within seconds. */
 private track(work:Promise<void>){const run=work.catch(()=>{console.error('twitch chat command failed');}).finally(()=>{this.commands.delete(run);});this.commands.add(run);}
 /** Resolves once every chat command in flight has answered (tests and shutdown). */
 async idle(){while(this.commands.size)await Promise.allSettled([...this.commands]);}
 async webhook(headers:Record<string,string>,body:Buffer){
  if(!this.verify(headers,body))return {status:403,body:'Invalid signature'};
  const data=JSON.parse(body.toString('utf8')),type=headers['twitch-eventsub-message-type'];
  if(type==='webhook_callback_verification')return {status:200,body:z.string().max(1000).parse(data.challenge)};
  if(type==='revocation'){const id=data.subscription?.condition?.broadcaster_user_id;if(typeof id==='string')await this.channelStatus(id,'error','Twitch withdrew the bot permission. Authorize it again.');return {status:204,body:''};}
  if(type!=='notification'||data.subscription?.type!=='channel.chat.message')return {status:204,body:''};
  const event=z.object({broadcaster_user_id:z.string(),broadcaster_user_name:z.string().max(80).optional(),chatter_user_id:z.string(),badges:z.array(z.object({set_id:z.string(),id:z.string().optional()})).max(50).optional(),message:z.object({text:z.string().max(2000)})}).parse(data.event);
  const bot=await this.savedBot(),channel=(await this.accounts.enabledBotChannels()).find(item=>item.id===event.broadcaster_user_id);
  if(!channel||!bot||bot.clientId!==this.config.clientId||data.subscription.condition?.user_id!==bot.id||data.subscription.condition?.broadcaster_user_id!==channel.id||event.chatter_user_id===bot.id)return {status:204,body:''};
  const messageId=headers['twitch-eventsub-message-id'];
  if(/^!plot(?:\s|$)|^!(yes|no|[1-6])\s*$/i.test(event.message.text.trim()))await this.enqueue(channel,`chat:${messageId}`,`Predict with PLOT at ${this.resolve(this.config.origin)}/app`);
  else if(this.config.trading&&/^!coin(?:\s|$)/i.test(event.message.text.trim())){
   const trading=this.config.trading,displayName=event.broadcaster_user_name?.trim()||channel.login;
   this.track((async()=>{
    const answer=await trading.command({id:channel.id,login:channel.login,displayName},{chatterId:event.chatter_user_id,broadcasterId:event.broadcaster_user_id,badges:event.badges??[]},event.message.text);
    if(answer)await this.enqueue(channel,answer.limited?`coin-limit:${channel.id}:${Math.floor(this.now()/60000)}`:`chat:${messageId}`,answer.reply);
   })());
  }
  return {status:204,body:''};
 }
 private async accessToken(){
  if(this.appToken&&this.appToken.expires>this.now()+60000)return this.appToken.value;
  const response=await this.request('https://id.twitch.tv/oauth2/token',{method:'POST',body:new URLSearchParams({client_id:this.config.clientId,client_secret:this.config.clientSecret,grant_type:'client_credentials'}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Could not authenticate the Twitch app');const token=z.object({access_token:z.string().min(1),expires_in:z.number().positive()}).parse(await response.json());this.appToken={value:token.access_token,expires:this.now()+token.expires_in*1000};return token.access_token;
 }
 private async api(path:string,init:RequestInit={}){
  const run=async()=>this.request(`https://api.twitch.tv/helix/${path}`,{...init,headers:{Authorization:`Bearer ${await this.accessToken()}`,'Client-Id':this.config.clientId,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000)});
  let response=await run();if(response.status===401){this.appToken=undefined;response=await run();}if(!response.ok)throw new Error(`Twitch API ${response.status}${await twitchError(response)}`);return response.status===204?{}:response.json();
 }
 private async subscriptions(){const all:Subscription[]=[];let after='';do{
  const page=z.object({data:z.array(z.object({id:z.string(),status:z.string(),type:z.string(),condition:z.object({broadcaster_user_id:z.string().optional(),user_id:z.string().optional()}),transport:z.object({method:z.string(),callback:z.string().optional()})})),pagination:z.object({cursor:z.string().optional()}).optional()}).parse(await this.api(`eventsub/subscriptions?first=100${after?'&after='+encodeURIComponent(after):''}`));all.push(...page.data);after=page.pagination?.cursor??'';if(all.length>10000)throw new Error('Too many subscriptions');
 }while(after);return all;}
 async sync(snapshot:(channelId:string)=>Promise<ChatMarket[]>,canRun:()=>boolean|Promise<boolean>=()=>true){
  if(!this.configured||!await canRun())return;
  const bot=await this.botAuthorization();if(bot?.clientId!==this.config.clientId)return;
  const channels=await this.accounts.enabledBotChannels(),subscriptions=await this.subscriptions();
  const owned=subscriptions.filter(sub=>sub.type==='channel.chat.message'&&sub.condition.user_id===bot.id&&sub.transport.method==='webhook'&&sub.transport.callback===this.webhookUrl);
  for(const sub of owned)if(!channels.some(channel=>channel.id===sub.condition.broadcaster_user_id)||!['enabled','webhook_callback_verification_pending'].includes(sub.status)){if(!await canRun())return;await this.api(`eventsub/subscriptions?id=${encodeURIComponent(sub.id)}`,{method:'DELETE'});}
  for(const channel of channels){
   if(!await canRun())return;
   try{
    const found=owned.find(sub=>sub.condition.broadcaster_user_id===channel.id&&['enabled','webhook_callback_verification_pending'].includes(sub.status));
    if(!found)await this.api('eventsub/subscriptions',{method:'POST',body:JSON.stringify({type:'channel.chat.message',version:'1',condition:{broadcaster_user_id:channel.id,user_id:bot.id},transport:{method:'webhook',callback:this.webhookUrl,secret:this.secret}})});
    const phase=found?.status==='enabled'?'connected':'connecting';await this.channelStatus(channel.id,phase);
    if(phase==='connected'){
     const url=this.channelUrl(channel.login);
     await this.enqueue(channel,`welcome:${channel.epoch}`,`Plot is connected to @${channel.login}. Type !plot to see the predictions. ${url}`);
     // Trading markets first: their announcement takes the market's id, so the generic one below skips it.
     if(this.config.trading)try{for(const announcement of await this.config.trading.announcements(channel.id,url))await this.enqueueOnce(channel,announcement);}catch{console.error('trading chat announcements unavailable');}
     for(const market of await snapshot(channel.id))await this.enqueue(channel,`prediction:${channel.id}:${market.id}`,`New prediction: ${market.title}. ${url}`);
    }
   }catch(error){console.error(`twitch chat sync failed for channel ${channel.id}: ${error instanceof Error?error.message:'unknown error'}`);await this.channelStatus(channel.id,'error','Could not connect chat. Reauthorize if Twitch withdrew permission.');}
  }
  if(!await canRun())return;
  const job=await this.database.transaction(async()=>{
   const reservation=await this.database.query('UPDATE plot_private.bot_authorizations SET next_send_at=clock_timestamp()+interval \'1600 milliseconds\' WHERE namespace=$1 AND next_send_at<=clock_timestamp() RETURNING bot_id',[this.namespace]);if(!reservation.rowCount)return null;
   await this.database.query(`UPDATE plot_private.bot_deliveries delivery SET status='failed' WHERE namespace=$1 AND status='pending' AND NOT EXISTS(SELECT 1 FROM plot_private.accounts account JOIN plot_private.account_identities identity ON identity.namespace=account.namespace AND identity.account_id=account.id AND identity.provider='twitch' JOIN plot_private.identity_roles role ON role.namespace=account.namespace AND role.account_id=account.id AND role.is_streamer WHERE account.namespace=delivery.namespace AND identity.subject=delivery.channel_id AND account.bot_enabled AND account.bot_epoch=delivery.epoch)`,[this.namespace]);
   const {rows}=await this.database.query(`UPDATE plot_private.bot_deliveries SET status='sending' WHERE namespace=$1 AND id=(SELECT delivery.id FROM plot_private.bot_deliveries delivery JOIN plot_private.bot_channels channel ON channel.namespace=delivery.namespace AND channel.channel_id=delivery.channel_id AND channel.phase='connected' WHERE delivery.namespace=$1 AND delivery.status='pending' ORDER BY delivery.created_at,delivery.id LIMIT 1 FOR UPDATE OF delivery SKIP LOCKED) RETURNING *`,[this.namespace]);return rows[0]??null;
  });
  if(!job||!await canRun())return;
  const current=(await this.accounts.enabledBotChannels()).some(channel=>channel.id===job.channel_id&&channel.epoch===job.epoch);let sent=false;
  if(current)try{const result=z.object({data:z.array(z.object({is_sent:z.boolean()})).length(1)}).parse(await this.api('chat/messages',{method:'POST',body:JSON.stringify({broadcaster_id:job.channel_id,sender_id:bot.id,message:job.message,for_source_only:true})}));sent=result.data[0].is_sent;}catch{sent=false;}
  await this.database.query('UPDATE plot_private.bot_deliveries SET status=$3,error=$4 WHERE namespace=$1 AND id=$2',[this.namespace,job.id,sent?'sent':'failed',sent?null:'Message delivery was not confirmed']);
 }
}
