import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Analytics} from '../src/cloud/analytics.js';
import {cloudApp} from '../src/cloud/app.js';
import {Database} from '../src/cloud/database.js';
import {LIMITS,requestLimits,type LimitName,type RequestLimits} from '../src/cloud/request-limits.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';

const config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};
const fill=(limits:RequestLimits,name:LimitName)=>{while(limits.take(name).allowed)continue;};
const clock=(t=Date.UTC(2026,11,6,12,0,10))=>{const now={t};return {now,limits:requestLimits(()=>now.t)};};

test('request limits allow exactly the cap per name within a minute',()=>{
 const {limits}=clock();
 for(const name of Object.keys(LIMITS) as LimitName[]){
  for(let i=0;i<LIMITS[name];i++)assert.deepEqual(limits.take(name),{allowed:true},`${name} ${i+1}`);
  assert.equal(limits.take(name).allowed,false,name);
 }
 assert.deepEqual(LIMITS,{public:1200,auth:120,events:1200,waitlist:120,'bot-auth':60});
});

test('request limits open a new window at the next minute',()=>{
 const {now,limits}=clock();fill(limits,'auth');
 now.t+=60_000;
 for(let i=0;i<LIMITS.auth;i++)assert.equal(limits.take('auth').allowed,true);
 assert.equal(limits.take('auth').allowed,false);
});

test('a rejected take reports the seconds until the next window',()=>{
 for(const [t,retryAfter] of [[Date.UTC(2026,11,6,12,0,10),50],[Date.UTC(2026,11,6,12,0,0),60],[Date.UTC(2026,11,6,12,0,59,500),1]]){
  const {limits}=clock(t);fill(limits,'bot-auth');
  assert.deepEqual(limits.take('bot-auth'),{allowed:false,retryAfter});
 }
});

test('request limit names are independent',()=>{
 const {limits}=clock();fill(limits,'public');fill(limits,'events');
 for(const name of ['auth','waitlist','bot-auth'] as const)assert.equal(limits.take(name).allowed,true,name);
 assert.equal(limits.take('public').allowed,false);
});

test('request limits never write request_limits',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.walletLogin('limits-wallet'),analytics=new Analytics({key:'phc_test',common:{network:'devnet'}},async()=>Response.json({status:1}));
 await withServer(cloudApp(db,config,fixtureProvider(),{analytics}),async base=>{
  const json={'content-type':'application/json',origin:config.AUTH_ORIGIN};
  assert.equal((await fetch(base+'/api/account/me',{headers:{authorization:`Bearer ${login.token}`}})).status,200);
  assert.equal((await fetch(base+'/api/auth/challenge',{method:'POST',headers:json,body:JSON.stringify({address:'11111111111111111111111111111111'})})).status,200);
  assert.equal((await fetch(base+'/api/waitlist',{method:'POST',headers:json,body:JSON.stringify({email:'limits@example.com'})})).status,200);
  assert.equal((await fetch(base+'/api/events',{method:'POST',headers:json,body:JSON.stringify({anonymousId:`anon-${randomUUID()}`,event:'landing_viewed',properties:{}})})).status,204);
  assert.notEqual((await fetch(base+'/api/twitch/bot/account/start',{method:'POST',headers:json,body:'{}'})).status,429);
 });
 await analytics.close();
 assert.equal((await db.query('SELECT 1 FROM plot_private.request_limits WHERE namespace=$1',[db.namespace])).rowCount,0);
}));

test('the shared limit answers 429 with Retry-After and recovers in the next window',sqlOptions,()=>withDatabase(async db=>{
 const {now,limits}=clock();
 await withServer(cloudApp(db,config,fixtureProvider(),{requestLimits:limits}),async base=>{
  const blockhash=()=>fetch(base+'/api/managed-wallet/blockhash');
  const challenge=()=>fetch(base+'/api/auth/challenge',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({address:'11111111111111111111111111111111'})});
  fill(limits,'public');
  const limited=await blockhash();
  assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'50');assert.deepEqual(await limited.json(),{error:'Too many requests. Try again in a minute.'});
  assert.equal((await challenge()).status,200);
  assert.equal((await fetch(base+'/API/Managed-Wallet/blockhash')).status,429,'the limit ignores path case like Express routing');
  fill(limits,'auth');
  assert.equal((await fetch(base+'/API/AUTH/challenge',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,429);
  const auth=await challenge();
  assert.equal(auth.status,429);assert.equal(auth.headers.get('retry-after'),'50');assert.deepEqual(await auth.json(),{error:'Too many requests. Try again in a minute.'});
  now.t+=60_000;
  assert.equal((await blockhash()).status,200);assert.equal((await challenge()).status,200);
 });
}));

test('waitlist and bot connections answer 429 with Retry-After',sqlOptions,()=>withDatabase(async db=>{
 const {limits}=clock();
 await withServer(cloudApp(db,config,fixtureProvider(),{requestLimits:limits}),async base=>{
  const expect429=async(response:Response,error:string)=>{assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'50');assert.deepEqual(await response.json(),{error});};
  fill(limits,'waitlist');
  await expect429(await fetch(base+'/api/waitlist',{method:'POST',headers:{'content-type':'application/json',origin:config.AUTH_ORIGIN},body:JSON.stringify({email:'limited@example.com'})}),'Too many sign-ups. Try again in a minute.');
  await expect429(await fetch(base+'/api/waitlist',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',origin:config.AUTH_ORIGIN},body:new URLSearchParams({email:'native@example.com'}),redirect:'manual'}),'Too many sign-ups. Try again in a minute.');
  fill(limits,'bot-auth');
  for(const path of ['/api/twitch/bot/start','/api/twitch/bot/account/start'])await expect429(await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',origin:config.AUTH_ORIGIN},body:'{}'}),'Too many pending connections');
 });
 assert.equal((await db.query('SELECT 1 FROM plot_private.waitlist WHERE namespace=$1',[db.namespace])).rowCount,0);
}));

test('health answers the same with the shared limit full',sqlOptions,()=>withDatabase(async db=>{
 const limits=requestLimits();fill(limits,'public');
 await withServer(cloudApp(db,config,fixtureProvider(),{requestLimits:limits}),async base=>{
  const original=db.pool.query.bind(db.pool);let queries=0;
  db.pool.query=((...args:Parameters<typeof db.pool.query>)=>{queries++;return original(...args);}) as typeof db.pool.query;
  const response=await fetch(base+'/api/health');db.pool.query=original as typeof db.pool.query;
  assert.equal(queries,2,'health still reads the worker heartbeat and worker_status');
  assert.equal(response.status,200);assert.equal(response.headers.get('retry-after'),null);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(Object.keys(await response.json()).sort(),['byteAccountAlert','marketMode','network','ok','protocol','service','solBalanceAlert','solBalances','sourceCheckedAt','sourceError','unlinkedMarkets','worker']);
 });
}));

test('a disconnected database no longer blocks the shared limit',async()=>{
 const url='postgres://invalid@127.0.0.1:1/unreachable',db=new Database(url,'test',{env:{}});
 try{await withServer(cloudApp(db,{...config,DATABASE_URL:url},fixtureProvider()),async base=>{
  const blockhash=await fetch(base+'/api/managed-wallet/blockhash');
  assert.equal(blockhash.status,200);assert.deepEqual(await blockhash.json(),{blockhash:'unused',lastValidBlockHeight:0});
  const me=await fetch(base+'/api/account/me',{headers:{authorization:'Bearer x'}});
  assert.equal(me.status,503);assert.deepEqual(await me.json(),{error:'Could not complete the operation'});
 });}finally{await db.close();}
});
