import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {SessionError,type AccountProfile,type TwitchIdentity,type GoogleIdentity,type IdentityStore} from '../identity.js';
import type {Database} from './database.js';
import {sessionPolicy,type SessionPolicy} from './session-policy.js';
export const tokenHash=(token:string)=>createHash('sha256').update(token).digest('hex');
type Identity={id:string;login?:string;displayName?:string;email?:string;linkedAt?:string};
export class Accounts implements IdentityStore {
 constructor(readonly database:Database,private readonly policy:SessionPolicy=sessionPolicy()){}
 private get namespace(){return this.database.namespace;}
 private async read(from:string,where:string,values:unknown[],prefix=''):Promise<AccountProfile>{
  const {rows}=await this.database.query(`${prefix}SELECT account.id,account.name,COALESCE(role.is_streamer,false) AS is_streamer,
   wallet.subject AS wallet,twitch.subject AS twitch_id,twitch.login,twitch.display_name AS twitch_name,twitch.linked_at AS twitch_at,
   google.subject AS google_id,google.display_name AS google_name,google.email,google.linked_at AS google_at,
   EXISTS(SELECT 1 FROM plot_private.plot_twitch_markets market WHERE market.namespace=account.namespace
    AND market.broadcaster=twitch.subject AND market.operator_managed) AS has_channel_market_history
   FROM ${from}
   LEFT JOIN plot_private.identity_roles role ON role.namespace=account.namespace AND role.account_id=account.id
   LEFT JOIN plot_private.account_identities wallet ON wallet.namespace=account.namespace AND wallet.account_id=account.id AND wallet.provider='wallet'
   LEFT JOIN plot_private.account_identities twitch ON twitch.namespace=account.namespace AND twitch.account_id=account.id AND twitch.provider='twitch'
   LEFT JOIN plot_private.account_identities google ON google.namespace=account.namespace AND google.account_id=account.id AND google.provider='google'
   WHERE ${where}`,values);
  const row=rows[0];if(!row)throw new SessionError('Invalid session. Sign in again.');
  return {id:row.id,name:row.name,wallet:row.wallet??null,isStreamer:row.is_streamer,streamerChannels:row.is_streamer&&row.login?[row.login]:[],
   ...(row.has_channel_market_history?{hasChannelMarketHistory:true}:{}),
   twitch:row.twitch_id?{id:row.twitch_id,login:row.login,displayName:row.twitch_name,linkedAt:row.twitch_at.toISOString()}:null,
   google:row.google_id?{id:row.google_id,displayName:row.google_name,email:row.email??undefined,linkedAt:row.google_at.toISOString()}:null};
 }
 async profile(id:string):Promise<AccountProfile>{return this.read('plot_private.accounts account','account.namespace=$1 AND account.id=$2',[this.namespace,id]);}
 async me(token:string):Promise<AccountProfile>{
  if(!token)throw new SessionError('Sign in to continue.');
  // One statement: only a session inside both limits is read, and it is renewed at most once per touch interval.
  return this.read('session JOIN plot_private.accounts account ON account.namespace=session.namespace AND account.id=session.account_id','true',
   [this.namespace,tokenHash(token),this.policy.idleMs/1000,this.policy.maxMs/1000,this.policy.touchMs/1000],
   `WITH session AS (SELECT namespace,token_hash,account_id,last_used_at FROM plot_private.account_sessions WHERE namespace=$1 AND token_hash=$2
     AND last_used_at > now()-make_interval(secs=>$3) AND counted_from > now()-make_interval(secs=>$4)),
    touched AS (UPDATE plot_private.account_sessions s SET last_used_at=now() FROM session
     WHERE s.namespace=session.namespace AND s.token_hash=session.token_hash AND session.last_used_at <= now()-make_interval(secs=>$5))
   `);
 }
 /** Ends every other session of this account; returns how many of them were still valid. */
 async logoutOthers(token:string){const account=await this.me(token);
  const {rows}=await this.database.query<{closed:number}>(`WITH gone AS (DELETE FROM plot_private.account_sessions
   WHERE namespace=$1 AND account_id=$2 AND token_hash<>$3 RETURNING last_used_at,counted_from)
   SELECT count(*)::int AS closed FROM gone WHERE last_used_at > now()-make_interval(secs=>$4) AND counted_from > now()-make_interval(secs=>$5)`,
   [this.namespace,account.id,tokenHash(token),this.policy.idleMs/1000,this.policy.maxMs/1000]);
  return rows[0]?.closed??0;}
 /** Ends this session only; the account stays signed in on other devices. */
 async logout(token:string){await this.database.query('DELETE FROM plot_private.account_sessions WHERE namespace=$1 AND token_hash=$2',[this.namespace,tokenHash(token)]);}
 private async putIdentity(accountId:string,provider:string,identity:Identity){
  const {rows}=await this.database.query('SELECT subject FROM plot_private.account_identities WHERE namespace=$1 AND account_id=$2 AND provider=$3',[this.namespace,accountId,provider]);
  if(rows[0]&&rows[0].subject!==identity.id)throw new Error(`Disconnect the existing ${provider} identity first.`);
  const result=await this.database.query(`INSERT INTO plot_private.account_identities(namespace,account_id,provider,subject,login,display_name,email,linked_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(namespace,provider,subject) DO UPDATE SET login=excluded.login,display_name=excluded.display_name,email=excluded.email
   WHERE plot_private.account_identities.account_id=excluded.account_id RETURNING subject`,[this.namespace,accountId,provider,identity.id,identity.login??null,identity.displayName??null,identity.email??null,identity.linkedAt??new Date().toISOString()]);
  if(!result.rowCount)throw new Error(`This ${provider} identity belongs to another account.`);
 }
 /** Removes the expired sessions of the namespace; runs after each login.
  * It uses the pool, not the caller's transaction, so a failure cannot abort that transaction, and skips locked rows so it never waits. */
 private async sweep(){await this.database.pool.query(`DELETE FROM plot_private.account_sessions WHERE (namespace,token_hash) IN (
  SELECT namespace,token_hash FROM plot_private.account_sessions WHERE namespace=$1
  AND (last_used_at <= now()-make_interval(secs=>$2) OR counted_from <= now()-make_interval(secs=>$3)) FOR UPDATE SKIP LOCKED)`,
  [this.namespace,this.policy.idleMs/1000,this.policy.maxMs/1000]);}
 private async login(provider:string,identity:Identity,preferredToken?:string,preferredId?:string){const result=await this.database.transaction(async()=>{
  await this.database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${this.namespace}:identity:${provider}:${identity.id}`]);
  const {rows}=await this.database.query('SELECT account_id FROM plot_private.account_identities WHERE namespace=$1 AND provider=$2 AND subject=$3',[this.namespace,provider,identity.id]);
  let id:string|undefined=rows[0]?.account_id;let created=false;
  if(!id&&preferredToken){const preferred=await this.me(preferredToken);if(!preferred.wallet)id=preferred.id;}
  if(!id&&preferredId){const preferred=await this.profile(preferredId);if(!preferred.wallet)id=preferred.id;}
  if(!id){id=randomUUID();created=true;await this.database.query('INSERT INTO plot_private.accounts(namespace,id,name) VALUES($1,$2,$3)',[this.namespace,id,identity.displayName??`Player ${id.slice(0,4)}`]);}
  await this.database.query('SELECT id FROM plot_private.accounts WHERE namespace=$1 AND id=$2 FOR UPDATE',[this.namespace,id]);
  await this.putIdentity(id,provider,identity);
  const token=randomBytes(32).toString('hex');await this.database.query('INSERT INTO plot_private.account_sessions(namespace,token_hash,account_id) VALUES($1,$2,$3)',[this.namespace,tokenHash(token),id]);
  return {token,account:await this.profile(id),created};
 });
  // Inside a caller's transaction its client is still checked out: waiting here for a second pooled client could stall concurrent logins.
  const sweep=this.sweep().catch(()=>{});if(!this.database.inTransaction)await sweep;return result;}
 walletLogin(wallet:string,preferredToken?:string){return this.login('wallet',{id:wallet},preferredToken);}
 walletLoginForAccount(wallet:string,accountId?:string){return this.login('wallet',{id:wallet},undefined,accountId);}
 loginWithTwitch(identity:TwitchIdentity){if(!/^\d+$/.test(identity.id)||!/^[a-z0-9_]{1,40}$/.test(identity.login))throw new Error('Invalid Twitch identity');return this.login('twitch',identity);}
 loginWithGoogle(identity:GoogleIdentity){if(!/^[0-9A-Za-z_-]{1,128}$/.test(identity.id))throw new Error('Invalid Google identity');return this.login('google',identity);}
 private link(token:string,provider:string,identity:Identity){return this.database.transaction(async()=>{const account=await this.me(token);await this.database.query('SELECT id FROM plot_private.accounts WHERE namespace=$1 AND id=$2 FOR UPDATE',[this.namespace,account.id]);await this.putIdentity(account.id,provider,identity);});}
 async linkTwitch(token:string,identity:TwitchIdentity){await this.link(token,'twitch',identity);return {twitch:identity,channel:identity.login};}
 async linkGoogle(token:string,identity:GoogleIdentity){await this.link(token,'google',identity);return {google:identity};}
 private unlink(token:string,provider:string){return this.database.transaction(async()=>{
  const account=await this.me(token);await this.database.query('SELECT id FROM plot_private.accounts WHERE namespace=$1 AND id=$2 FOR UPDATE',[this.namespace,account.id]);
  const {rows}=await this.database.query('SELECT provider FROM plot_private.account_identities WHERE namespace=$1 AND account_id=$2',[this.namespace,account.id]);
  if(rows.length===1&&rows[0].provider===provider)throw new Error('You cannot disconnect your only sign-in method');
  await this.database.query('DELETE FROM plot_private.account_identities WHERE namespace=$1 AND account_id=$2 AND provider=$3',[this.namespace,account.id,provider]);
  if(provider==='twitch')await this.database.query('UPDATE plot_private.accounts SET bot_enabled=false,bot_epoch=NULL WHERE namespace=$1 AND id=$2',[this.namespace,account.id]);
  return {ok:true};
 });}
 unlinkTwitch(token:string){return this.unlink(token,'twitch');}
 unlinkGoogle(token:string){return this.unlink(token,'google');}
 async ownsWallet(id:string,wallet:string){const {rowCount}=await this.database.query("SELECT 1 FROM plot_private.account_identities WHERE namespace=$1 AND account_id=$2 AND provider='wallet' AND subject=$3",[this.namespace,id,wallet]);return !!rowCount;}
 async streamerChannel(identifier:string){const {rows}=await this.database.query(`SELECT identity.subject AS id,identity.login FROM plot_private.account_identities identity JOIN plot_private.identity_roles role ON role.namespace=identity.namespace AND role.account_id=identity.account_id AND role.is_streamer WHERE identity.namespace=$1 AND identity.provider='twitch' AND (identity.subject=$2 OR identity.login=lower($2)) LIMIT 1`,[this.namespace,identifier]);return rows[0] as {id:string;login:string}|undefined;}
 async channels(){const {rows}=await this.database.query(`SELECT login FROM plot_private.followed_channels WHERE namespace=$1 UNION SELECT identity.login FROM plot_private.account_identities identity JOIN plot_private.identity_roles role ON role.namespace=identity.namespace AND role.account_id=identity.account_id AND role.is_streamer WHERE identity.namespace=$1 AND identity.provider='twitch' ORDER BY login`,[this.namespace]);return rows.map(row=>row.login as string);}
 async watch(channel:string){if(!/^[a-zA-Z0-9_]{1,40}$/.test(channel))throw new Error('Invalid channel');await this.database.query('INSERT INTO plot_private.followed_channels(namespace,login) VALUES($1,$2) ON CONFLICT DO NOTHING',[this.namespace,channel.toLowerCase()]);return this.channels();}
 async enabledBotChannels(){const {rows}=await this.database.query(`SELECT identity.subject AS id,identity.login,account.bot_epoch AS epoch FROM plot_private.accounts account JOIN plot_private.account_identities identity ON identity.namespace=account.namespace AND identity.account_id=account.id AND identity.provider='twitch' JOIN plot_private.identity_roles role ON role.namespace=account.namespace AND role.account_id=account.id AND role.is_streamer WHERE account.namespace=$1 AND account.bot_enabled AND account.bot_epoch IS NOT NULL`,[this.namespace]);return rows as {id:string;login:string;epoch:string}[];}
 async botState(token:string){const account=await this.me(token);const enabled=account.twitch?!!(await this.enabledBotChannels()).find(channel=>channel.id===account.twitch!.id):false;return {enabled,twitch:account.twitch};}
 async setBotEnabled(token:string,enabled:boolean,expected?:{accountId:string;twitchId:string}){return this.database.transaction(async()=>{const session=await this.me(token);await this.database.query('SELECT id FROM plot_private.accounts WHERE namespace=$1 AND id=$2 FOR UPDATE',[this.namespace,session.id]);const account=await this.profile(session.id);if(!account.twitch||enabled&&!account.isStreamer)throw new Error('A linked streamer account is required');if(expected&&(account.id!==expected.accountId||account.twitch.id!==expected.twitchId))throw new Error('The account changed while connecting');await this.database.query('UPDATE plot_private.accounts SET bot_enabled=$3,bot_epoch=CASE WHEN $3 AND NOT bot_enabled THEN $4 ELSE bot_epoch END WHERE namespace=$1 AND id=$2',[this.namespace,account.id,enabled,randomUUID()]);return {enabled,channel:account.twitch.login};});}
}
