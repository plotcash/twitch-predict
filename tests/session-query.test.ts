import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import {tokenHash} from '../src/cloud/accounts.js';
import type {Database} from '../src/cloud/database.js';
import {withDatabase,sqlOptions,testDatabaseUrl} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';
import {grantStreamer} from './fixtures/streamer-role.js';
const config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};
// pg's pool.query checks out a client through pool.connect synchronously; that inner connect is the same query.
const countQueries=(db:Database)=>{
 const counter={queries:0},query=db.pool.query.bind(db.pool),connect=db.pool.connect.bind(db.pool);let inQuery=false;
 db.pool.query=((...args:Parameters<typeof query>)=>{counter.queries++;inQuery=true;try{return query(...args);}finally{inQuery=false;}}) as typeof db.pool.query;
 db.pool.connect=((...args:Parameters<typeof connect>)=>{if(!inQuery)counter.queries++;return connect(...args);}) as typeof db.pool.connect;
 return counter;
};
const me=(base:string,token?:string)=>fetch(`${base}/api/account/me`,{headers:token?{authorization:`Bearer ${token}`}:{}});

test('an authenticated request stays within its query budget',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token}=await accounts.walletLogin('budget-wallet'),counter=countQueries(db),headers={authorization:`Bearer ${token}`};
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  counter.queries=0;const profile=await fetch(`${base}/api/account/me`,{headers});
  assert.equal(profile.status,200);assert.ok(counter.queries<=1,`/api/account/me made ${counter.queries} queries`);
  assert.equal((await profile.json()).wallet,'budget-wallet');
  counter.queries=0;const account=await fetch(`${base}/api/plot/v1/account`,{headers});
  assert.equal(account.status,200);assert.ok(counter.queries<=2,`/api/plot/v1/account made ${counter.queries} queries`);
 });
}));

test('signing out, unlinking and losing the streamer role apply on the next request',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token}=await accounts.walletLogin('revoke-wallet');
 await accounts.linkTwitch(token,{id:'123',login:'budget_streamer',displayName:'Budget',linkedAt:new Date().toISOString()});await grantStreamer(accounts,token);
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  const headers={authorization:`Bearer ${token}`,'content-type':'application/json'};
  const streamer=await (await me(base,token)).json();assert.equal(streamer.isStreamer,true);assert.deepEqual(streamer.streamerChannels,['budget_streamer']);
  await db.query('UPDATE plot_private.identity_roles SET is_streamer=false WHERE namespace=$1',[db.namespace]);
  const viewer=await (await me(base,token)).json();assert.equal(viewer.isStreamer,false);assert.deepEqual(viewer.streamerChannels,[]);
  assert.equal((await fetch(`${base}/api/twitch/disconnect`,{method:'POST',headers,body:'{}'})).status,200);
  assert.equal((await (await me(base,token)).json()).twitch,null);
  const other=await accounts.walletLogin('revoke-wallet');
  assert.equal((await fetch(`${base}/api/account/logout`,{method:'POST',headers,body:'{}'})).status,200);
  assert.equal((await me(base,token)).status,401);assert.equal((await me(base,other.token)).status,200);
 });
}));

test('session errors keep their status and messages',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token,account}=await accounts.walletLogin('errors-wallet');
 await accounts.linkTwitch(token,{id:'456',login:'errors_streamer',displayName:'Errors',linkedAt:new Date().toISOString()});await grantStreamer(accounts,token);
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  const missing=await me(base);assert.equal(missing.status,401);assert.deepEqual(await missing.json(),{error:'Sign in to continue.'});
  const unknown=await me(base,'not-a-session');assert.equal(unknown.status,401);assert.deepEqual(await unknown.json(),{error:'Invalid session. Sign in again.'});
 });
 const byToken=await accounts.me(token);assert.deepEqual(await accounts.profile(account.id),byToken);assert.equal(byToken.twitch?.login,'errors_streamer');
 await assert.rejects(accounts.profile('00000000-0000-0000-0000-000000000000'),{message:'Invalid session. Sign in again.'});
}));

test('renewing a session writes at most once per interval and keeps the query budget',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {token}=await accounts.walletLogin('renew-budget-wallet'),headers={authorization:`Bearer ${token}`};
 const row=async()=>(await db.query<{xmin:string;last_used_at:Date}>('SELECT xmin::text,last_used_at FROM plot_private.account_sessions WHERE namespace=$1 AND token_hash=$2',[db.namespace,tokenHash(token)])).rows[0]!;
 await db.query("UPDATE plot_private.account_sessions SET last_used_at=now()-interval '2 hours' WHERE namespace=$1 AND token_hash=$2",[db.namespace,tokenHash(token)]);
 const counter=countQueries(db);
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  counter.queries=0;const renewed=await fetch(`${base}/api/account/me`,{headers});
  assert.equal(renewed.status,200);assert.ok(counter.queries<=1,`renewing /api/account/me made ${counter.queries} queries`);
  const after=await row();assert.ok(Date.now()-after.last_used_at.getTime()<60_000);
  for(const path of ['/api/account/me','/api/account/me','/api/account/me','/api/plot/v1/account']){
   counter.queries=0;const response=await fetch(`${base}${path}`,{headers});const budget=path==='/api/account/me'?1:2;
   assert.equal(response.status,200);assert.ok(counter.queries<=budget,`${path} made ${counter.queries} queries`);
  }
  const unchanged=await row();assert.equal(unchanged.xmin,after.xmin);assert.equal(unchanged.last_used_at.getTime(),after.last_used_at.getTime());
 });
}));
