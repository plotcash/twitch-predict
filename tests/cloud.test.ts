import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {getBase58Decoder} from '@solana/kit';
import {CloudAuth} from '../src/cloud/auth.js';
import {CloudTwitchAuth} from '../src/cloud/twitch-auth.js';
import {cloudApp} from '../src/cloud/app.js';
import {Database} from '../src/cloud/database.js';
import {Accounts} from '../src/cloud/accounts.js';
import {requestLimits} from '../src/cloud/request-limits.js';
import {withDatabase,sqlOptions,testDatabaseUrl} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';
const config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};

test('wallet nonce is consumed once across instances and expired worker is fenced',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const a=new CloudAuth(accounts,db),b=new CloudAuth(new Accounts(db),db);
 const keys=generateKeyPairSync('ed25519'),wallet=getBase58Decoder().decode(keys.publicKey.export({format:'der',type:'spki'}).subarray(-32));
 const challenge=await a.challenge(wallet,config.AUTH_ORIGIN),signature=sign(null,Buffer.from(challenge.message),keys.privateKey).toString('base64');
 const results=await Promise.allSettled([a.authenticate(challenge.challengeId,signature,config.AUTH_ORIGIN),b.authenticate(challenge.challengeId,signature,config.AUTH_ORIGIN)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal((await db.query('SELECT 1 FROM plot_private.auth_challenges WHERE namespace=$1',[db.namespace])).rowCount,0);
 assert.equal(await db.allowRequest('test',1),true);assert.equal(await db.allowRequest('test',1),false);
 assert.equal(await db.lease('twitch-worker','old',30),true);assert.equal(await db.lease('twitch-worker','new',30),false);
 await db.query("UPDATE plot_private.leases SET expires_at=now()-interval '1 second' WHERE namespace=$1",[db.namespace]);
 assert.equal(await db.lease('twitch-worker','new',30),true);assert.equal(await db.ownsLease('twitch-worker','old'),false);
}));

test('durable OAuth consumes callbacks across instances before network I/O and links once',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.walletLogin('sql-oauth-wallet');let exchanges=0;
 const settings={clientId:'fixture',clientSecret:'server-secret',origin:config.AUTH_ORIGIN};
 const request:typeof fetch=async url=>{
  if(String(url).endsWith('/token')){exchanges++;assert.equal((await db.query("SELECT 1 FROM plot_private.oauth_flows WHERE namespace=$1 AND stage='flow'",[db.namespace])).rowCount,0);return Response.json({access_token:'ephemeral',token_type:'bearer'});}
  if(String(url).endsWith('/validate'))return Response.json({client_id:'fixture',user_id:'12345',login:'sql_fixture',expires_in:3600});
  if(String(url).endsWith('/users'))return Response.json({data:[{id:'12345',login:'sql_fixture',display_name:'SQL Fixture'}]});
  return new Response(null,{status:200});
 };
 const a=new CloudTwitchAuth(accounts,db,settings,request),b=new CloudTwitchAuth(accounts,db,settings,request),start=await a.start(login.token),state=new URL(start.url).searchParams.get('state')!;
 const callbacks=await Promise.allSettled([a.callback(state,start.cookie,'code'),b.callback(state,start.cookie,'code')]);assert.equal(exchanges,1);
 const success=callbacks.find(r=>r.status==='fulfilled');assert.ok(success?.status==='fulfilled');
 await b.complete(login.token,success.value,start.cookie);await assert.rejects(a.complete(login.token,success.value,start.cookie));
 assert.equal((await accounts.me(login.token)).twitch?.login,'sql_fixture');
 assert.equal((await db.query('SELECT 1 FROM plot_private.oauth_flows WHERE namespace=$1',[db.namespace])).rowCount,0);
}));

test('configuration and packages work with a disconnected database and perform zero queries',async()=>{
 const db=new Database('postgres://invalid@127.0.0.1:1/unreachable','test',{env:{}});let queries=0;
 db.query=(()=>{queries++;throw new Error('Unexpected database access');}) as typeof db.query;
 db.pool.query=(()=>{queries++;throw new Error('Unexpected database access');}) as typeof db.pool.query;const app=cloudApp(db,{...config,DATABASE_URL:'postgres://invalid@127.0.0.1:1/unreachable'},fixtureProvider());
 try{await withServer(app,async base=>{
  for(const path of ['/api/managed-wallet/config','/api/plot/v1/config','/api/plot/v1/packages','/api/auth/config','/api/google/config','/api/twitch/config'])assert.equal((await fetch(base+path)).status,200,path);
  assert.equal(queries,0);
 });}finally{await db.close();}
});

test('generic HTTP uses the selected provider, scoped SQL identity and no legacy documents',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.walletLogin('service-wallet'),seen:string[]=[];
 const originalQuery=db.query.bind(db);db.query=((sql:string,values?:unknown[])=>{assert.ok(!sql.includes('plot_private.documents'));return originalQuery(sql,values);}) as typeof db.query;
 const provider=fixtureProvider({invoke:async(action,actor)=>{assert.equal(actor.wallet,'service-wallet');seen.push(action);return {id:'external-1',mode:'server',status:'confirmed'};}});
 await withServer(cloudApp(db,config,provider),async base=>{
  const headers={authorization:`Bearer ${login.token}`,'content-type':'application/json'};
  assert.equal((await fetch(base+'/api/account/me',{headers})).status,200);
  const action=await fetch(base+'/api/plot/v1/actions',{method:'POST',headers,body:JSON.stringify({operation:'claim'})});assert.equal(action.status,200);assert.deepEqual(seen,['action.prepare']);
  assert.equal((await fetch(base+'/api/plot/v1/account',{headers})).status,200);
  for(const path of ['/api/pair','/api/byte/status','/api/points/bet','/api/points/claim'])assert.equal((await fetch(base+path,{method:path.includes('/api/points/')?'POST':'GET',headers,body:path.includes('/api/points/')?'{}':undefined})).status,404);
  assert.equal((await fetch(base+'/api/account/me',{headers:{origin:'https://evil.example'}})).status,403);
  const challenge=await fetch(base+'/api/auth/challenge',{method:'POST',headers:{'content-type':'application/json','x-forwarded-host':'evil.example'},body:JSON.stringify({address:'11111111111111111111111111111111'})}).then(r=>r.json());assert.ok(challenge.message.startsWith('plot.example wants'));
  const watch=(channel:string)=>fetch(base+'/api/channels',{method:'POST',headers,body:JSON.stringify({channel})});
  assert.equal((await watch('https://invalid.example')).status,400);await Promise.all([watch('NEW_STREAMER'),watch('new_streamer')]);assert.deepEqual(await accounts.channels(),['new_streamer']);
  // Logging out ends this session and leaves the other devices signed in.
  const other=await accounts.walletLogin('service-wallet'),me=(token:string)=>fetch(base+'/api/account/me',{headers:{authorization:`Bearer ${token}`}}).then(response=>response.status);
  assert.equal((await fetch(base+'/api/account/logout',{method:'POST',headers,body:'{}'})).status,200);
  assert.deepEqual([await me(login.token),await me(other.token)],[401,200]);
 });
 db.query=originalQuery;
}));

test('waitlist HTTP validates native forms, foreign origins and rate limits',sqlOptions,()=>withDatabase(async db=>{
 const limits=requestLimits();
 await withServer(cloudApp(db,config,fixtureProvider(),{requestLimits:limits}),async base=>{
  const signup=(email:string)=>fetch(base+'/api/waitlist',{method:'POST',headers:{'content-type':'application/json',origin:config.AUTH_ORIGIN},body:JSON.stringify({email})});
  const responses=await Promise.all([signup('viewer@example.com'),signup('VIEWER@example.com')]);for(const response of responses)assert.equal(response.status,200);
  assert.equal((await signup('invalid')).status,400);
  const native=await fetch(base+'/api/waitlist',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',origin:config.AUTH_ORIGIN},body:new URLSearchParams({email:'native@example.com'}),redirect:'manual'});assert.equal(native.status,303);
  assert.equal((await db.query('SELECT 1 FROM plot_private.waitlist WHERE namespace=$1',[db.namespace])).rowCount,2);
  while(limits.take('waitlist').allowed)continue;
  const limited=await signup('limited@example.com');assert.equal(limited.status,429);assert.match(limited.headers.get('retry-after')??'',/^([1-9]|[1-5]\d|60)$/);
 });
}));
