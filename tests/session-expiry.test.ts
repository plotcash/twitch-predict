import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Accounts,tokenHash} from '../src/cloud/accounts.js';
import {cloudApp} from '../src/cloud/app.js';
import {Database} from '../src/cloud/database.js';
import {randomUUID} from 'node:crypto';
import {sessionPolicy} from '../src/cloud/session-policy.js';
import {withDatabase,sqlOptions,testDatabaseUrl} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';
const hour=3_600_000,config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl},invalid={message:'Invalid session. Sign in again.'};
const age=(db:Database,token:string,column:'last_used_at'|'counted_from',hours:number)=>
 db.query(`UPDATE plot_private.account_sessions SET ${column}=now()-make_interval(hours=>$3) WHERE namespace=$1 AND token_hash=$2`,[db.namespace,tokenHash(token),hours]);
const sessions=async(db:Database)=>(await db.query<{token_hash:string}>('SELECT token_hash FROM plot_private.account_sessions WHERE namespace=$1',[db.namespace])).rows.map(row=>row.token_hash).sort();
const lastUsed=async(db:Database,token:string)=>(await db.query<{last_used_at:Date}>('SELECT last_used_at FROM plot_private.account_sessions WHERE namespace=$1 AND token_hash=$2',[db.namespace,tokenHash(token)])).rows[0]!.last_used_at;

test('the session policy defaults to 30 and 90 days, validates both limits and is documented',()=>{
 for(const env of [{},{PLOT_SESSION_IDLE_HOURS:'',PLOT_SESSION_MAX_HOURS:''}])assert.deepEqual(sessionPolicy(env),{idleMs:720*hour,maxMs:2160*hour,touchMs:hour});
 assert.deepEqual(sessionPolicy({PLOT_SESSION_IDLE_HOURS:'1'}),{idleMs:hour,maxMs:2160*hour,touchMs:hour/2});
 assert.deepEqual(sessionPolicy({PLOT_SESSION_IDLE_HOURS:'2',PLOT_SESSION_MAX_HOURS:'4'}),{idleMs:2*hour,maxMs:4*hour,touchMs:hour});
 for(const key of ['PLOT_SESSION_IDLE_HOURS','PLOT_SESSION_MAX_HOURS'])for(const value of ['0','-1','1.5','abc','1000000'])
  assert.throws(()=>sessionPolicy({[key]:value}),{message:`Invalid ${key}`},`${key}=${value}`);
 assert.throws(()=>sessionPolicy({PLOT_SESSION_IDLE_HOURS:'10',PLOT_SESSION_MAX_HOURS:'9'}),{message:'Invalid PLOT_SESSION_MAX_HOURS'});
 for(const file of ['.env.example','docs/account-sessions.md'])for(const key of ['PLOT_SESSION_IDLE_HOURS','PLOT_SESSION_MAX_HOURS'])
  assert.ok(readFileSync(file,'utf8').includes(key),`${file} documents ${key}`);
});

test('the migration keeps existing sessions and lets the previous code create, read and delete them',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const migration=readFileSync('migrations/024-account-session-expiry.sql','utf8');
 assert.ok(migration.includes('plot_private.account_sessions'));
 const client=await db.pool.connect();
 try{
  await client.query('CREATE TEMP TABLE account_sessions_legacy(namespace text NOT NULL,token_hash text NOT NULL,account_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(namespace,token_hash))');
  const {rows:[old]}=await client.query<{created_at:Date}>("INSERT INTO account_sessions_legacy(namespace,token_hash,account_id,created_at) VALUES('n','old','a',now()-interval '400 days') RETURNING created_at");
  await client.query('BEGIN');
  await client.query(migration.replaceAll('plot_private.account_sessions','pg_temp.account_sessions_legacy'));
  const {rows:[{at}]}=await client.query<{at:Date}>('SELECT now() AS at');
  await client.query('COMMIT');
  const {rows:[row]}=await client.query("SELECT created_at,last_used_at,counted_from FROM account_sessions_legacy WHERE token_hash='old'");
  assert.equal(row.last_used_at.getTime(),at.getTime());assert.equal(row.counted_from.getTime(),at.getTime());
  assert.equal(row.created_at.getTime(),old!.created_at.getTime());
  await client.query("INSERT INTO account_sessions_legacy(namespace,token_hash,account_id) VALUES('n','new','a')");
  const {rows:[fresh]}=await client.query("SELECT last_used_at,counted_from FROM account_sessions_legacy WHERE token_hash='new'");
  assert.ok(fresh.last_used_at instanceof Date&&fresh.counted_from instanceof Date);
 }finally{await client.query('DROP TABLE IF EXISTS pg_temp.account_sessions_legacy').catch(()=>{});client.release();}
 // Previous code against the new schema: INSERT (namespace,token_hash,account_id), SELECT by hash with JOIN, DELETE by hash.
 const {account}=await accounts.walletLogin('legacy-wallet');
 await db.query("INSERT INTO plot_private.account_sessions(namespace,token_hash,account_id,created_at) VALUES($1,$2,$3,now()-interval '400 days')",[db.namespace,tokenHash('legacy-token'),account.id]);
 assert.equal((await accounts.me('legacy-token')).id,account.id);
 const legacy=await db.query('SELECT account.id FROM plot_private.account_sessions session JOIN plot_private.accounts account ON account.namespace=session.namespace AND account.id=session.account_id WHERE session.namespace=$1 AND session.token_hash=$2',[db.namespace,tokenHash('legacy-token')]);
 assert.equal(legacy.rows[0]?.id,account.id);
 await db.query('DELETE FROM plot_private.account_sessions WHERE namespace=$1 AND token_hash=$2',[db.namespace,tokenHash('legacy-token')]);
 await assert.rejects(accounts.me('legacy-token'),{message:'Invalid session. Sign in again.'});
}));

test('a session expires after the idle limit without use',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token}=await accounts.walletLogin('idle-wallet');
 await age(db,token,'last_used_at',719);assert.equal((await accounts.me(token)).wallet,'idle-wallet');
 await age(db,token,'last_used_at',721);await assert.rejects(accounts.me(token),invalid);
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  const response=await fetch(`${base}/api/account/me`,{headers:{authorization:`Bearer ${token}`}});
  assert.equal(response.status,401);assert.deepEqual(await response.json(),{error:'Invalid session. Sign in again.'});
 });
}));

test('a session expires after the maximum lifetime even when it is used',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token}=await accounts.walletLogin('max-wallet');
 await age(db,token,'counted_from',2159);assert.equal((await accounts.me(token)).wallet,'max-wallet');
 await age(db,token,'counted_from',2161);await assert.rejects(accounts.me(token),invalid);
}));

test('the configured limits apply to sessions created before',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token}=await accounts.walletLogin('config-wallet');await age(db,token,'last_used_at',3);
 const short=new Accounts(db,sessionPolicy({PLOT_SESSION_IDLE_HOURS:'2',PLOT_SESSION_MAX_HOURS:'4'}));
 await assert.rejects(short.me(token),invalid);
 assert.equal((await new Accounts(db).me(token)).wallet,'config-wallet');
}));

test('using a session renews its idle limit',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token}=await accounts.walletLogin('renew-wallet');
 await age(db,token,'last_used_at',2);await accounts.me(token);
 assert.ok(Date.now()-(await lastUsed(db,token)).getTime()<60_000);
 await age(db,token,'last_used_at',719);await accounts.me(token);
 await db.query("UPDATE plot_private.account_sessions SET last_used_at=last_used_at-interval '2 hours' WHERE namespace=$1 AND token_hash=$2",[db.namespace,tokenHash(token)]);
 assert.equal((await accounts.me(token)).wallet,'renew-wallet');
}));

test('signing in removes expired sessions of the namespace and survives a failed sweep',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const idle=await accounts.walletLogin('sweep-x'),max=await accounts.walletLogin('sweep-x'),kept=await accounts.walletLogin('sweep-x'),other=await accounts.walletLogin('sweep-y');
 await age(db,idle.token,'last_used_at',721);await age(db,max.token,'counted_from',2161);
 const fresh=await accounts.walletLogin('sweep-new');
 assert.deepEqual(await sessions(db),[kept,other,fresh].map(login=>tokenHash(login.token)).sort());
 const query=db.pool.query.bind(db.pool);let failed=0;
 db.pool.query=((sql:string,values?:unknown[])=>sql.includes('DELETE FROM plot_private.account_sessions')&&sql.includes('last_used_at <=')?(failed++,Promise.reject(new Error('sweep failed'))):query(sql,values)) as typeof db.pool.query;
 try{const after=await accounts.walletLogin('sweep-x');assert.equal(failed,1);assert.equal((await accounts.me(after.token)).wallet,'sweep-x');}finally{db.pool.query=query;}
}));

test('a sweep that cannot lock an expired session does not undo a login inside an outer transaction',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const old=await accounts.walletLogin('locked-old');await age(db,old.token,'last_used_at',721);
 const blocker=await db.pool.connect();
 await blocker.query('BEGIN');await blocker.query('SELECT 1 FROM plot_private.account_sessions WHERE namespace=$1 AND token_hash=$2 FOR UPDATE',[db.namespace,tokenHash(old.token)]);
 try{
  // Twitch/Google: the login is the last statement of the outer transaction.
  const twitch=await db.transaction(async()=>{await db.query("SET LOCAL lock_timeout='200ms'");return accounts.walletLogin('locked-twitch');});
  assert.equal((await accounts.me(twitch.token)).wallet,'locked-twitch');
  // Phantom: the outer transaction keeps working after the login.
  const phantom=await db.transaction(async()=>{await db.query("SET LOCAL lock_timeout='200ms'");const login=await accounts.walletLogin('locked-phantom');await db.query('SELECT 1');return login;});
  assert.equal((await accounts.me(phantom.token)).wallet,'locked-phantom');
 }finally{await blocker.query('ROLLBACK');blocker.release();}
}));

test('a login inside an outer transaction does not wait for a second pooled client',sqlOptions,async()=>{
 const db=new Database(testDatabaseUrl!,`test-${randomUUID()}`,{env:{},maxConnections:1}),accounts=new Accounts(db);
 try{
  await db.migrate();const started=Date.now();
  const login=await db.transaction(()=>accounts.walletLogin('single-client'));
  assert.ok(Date.now()-started<5000,`login took ${Date.now()-started} ms`);
  assert.equal((await accounts.me(login.token)).wallet,'single-client');
  await db.query('DELETE FROM plot_private.accounts WHERE namespace=$1',[db.namespace]);
 }finally{await db.close();}
});

test('closing the other sessions keeps this one and the other accounts',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const current=await accounts.walletLogin('close-wallet');await accounts.walletLogin('close-wallet');await accounts.walletLogin('close-wallet');
 const expired=await accounts.walletLogin('close-wallet'),other=await accounts.walletLogin('close-other');
 await age(db,expired.token,'last_used_at',721);
 assert.equal(await accounts.logoutOthers(current.token),2);
 const rows=async()=>(await db.query('SELECT 1 FROM plot_private.account_sessions WHERE namespace=$1 AND account_id=$2',[db.namespace,current.account.id])).rowCount;
 assert.equal(await rows(),1);
 assert.equal((await accounts.me(current.token)).wallet,'close-wallet');assert.equal((await accounts.me(other.token)).wallet,'close-other');
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  const close=(token?:string)=>fetch(`${base}/api/account/sessions/close-others`,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},body:'{}'});
  const again=await close(current.token);assert.equal(again.status,200);assert.deepEqual(await again.json(),{closed:0});
  const missing=await close();assert.equal(missing.status,401);assert.deepEqual(await missing.json(),{error:'Sign in to continue.'});
  const stale=await accounts.walletLogin('close-wallet');await age(db,stale.token,'last_used_at',721);
  const rejected=await close(stale.token);assert.equal(rejected.status,401);assert.deepEqual(await rejected.json(),{error:'Invalid session. Sign in again.'});
  assert.equal(await rows(),2);
 });
}));
