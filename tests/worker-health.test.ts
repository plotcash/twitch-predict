import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {DEFAULT_WORKER_STALE_SECONDS,workerHealth,workerStaleSeconds,workerState} from '../src/cloud/worker-health.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';

const config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};
const health=(base:string)=>fetch(base+'/api/health').then(async response=>({status:response.status,body:await response.json() as Record<string,unknown>}));
const age=(database:Database,seconds:number)=>database.query("UPDATE plot_private.leases SET heartbeat=now()-$2*interval '1 second' WHERE namespace=$1 AND name='twitch-worker'",[database.namespace,seconds]);
const worker=(database:Database,env:NodeJS.ProcessEnv={})=>withServer(cloudApp(database,{...config,...env},fixtureProvider()),async base=>health(base));

test('the stale threshold is a positive number of seconds, or 60',()=>{
  assert.equal(DEFAULT_WORKER_STALE_SECONDS,60);
  assert.equal(workerStaleSeconds({}),60);
  assert.equal(workerStaleSeconds({PLOT_WORKER_STALE_SECONDS:'15'}),15);
  assert.equal(workerStaleSeconds({PLOT_WORKER_STALE_SECONDS:'2.5'}),2.5);
  for(const value of ['','0','-5','abc','NaN','Infinity'])assert.equal(workerStaleSeconds({PLOT_WORKER_STALE_SECONDS:value}),60,value);
});

test('a worker state comes from its heartbeat age and lease',()=>{
  assert.equal(workerState(null,60),'idle');
  assert.equal(workerState({active:true,age_seconds:5},60),'active');
  assert.equal(workerState({active:true,age_seconds:60},60),'active');
  assert.equal(workerState({active:true,age_seconds:61},60),'stale');
  assert.equal(workerState({active:false,age_seconds:61},60),'stale');
  assert.equal(workerState({active:false,age_seconds:40},60),'stale');
});

test('health reports the worker idle without a lease',sqlOptions,()=>withDatabase(async database=>{
  const {status,body}=await worker(database);
  assert.equal(status,200);assert.equal(body.ok,true);assert.equal(body.worker,'idle');
  const result=await workerHealth(database,{});
  assert.deepEqual(result,{ok:false,worker:'idle',staleSeconds:60,heartbeat:null});
}));

test('health reports the worker active with a fresh lease',sqlOptions,()=>withDatabase(async database=>{
  assert.equal(await database.lease('twitch-worker','worker-1'),true);
  const {status,body}=await worker(database);
  assert.equal(status,200);assert.equal(body.ok,true);assert.equal(body.worker,'active');
  const result=await workerHealth(database,{});
  assert.equal(result.ok,true);assert.equal(result.worker,'active');assert.ok(result.heartbeat instanceof Date);
}));

test('health reports the worker stale when its heartbeat is older than the threshold, and still answers 200',sqlOptions,()=>withDatabase(async database=>{
  await database.lease('twitch-worker','worker-1');
  await age(database,120);
  const {status,body}=await worker(database);
  assert.equal(status,200);assert.equal(body.ok,true);assert.equal(body.worker,'stale');
  assert.deepEqual(Object.keys(body).sort(),['byteAccountAlert','marketMode','network','ok','protocol','service','solBalanceAlert','solBalances','sourceCheckedAt','sourceError','unlinkedMarkets','worker']);
  const result=await workerHealth(database,{});
  assert.equal(result.ok,false);assert.equal(result.worker,'stale');
  await database.lease('twitch-worker','worker-1');
  assert.equal((await workerHealth(database,{})).worker,'active','a renewed lease is healthy again');
}));

test('an expired lease is stale even when its heartbeat is fresh',sqlOptions,()=>withDatabase(async database=>{
  await database.lease('twitch-worker','worker-1');
  await database.query("UPDATE plot_private.leases SET expires_at=now()-interval '1 second' WHERE namespace=$1 AND name='twitch-worker'",[database.namespace]);
  const {status,body}=await worker(database);
  assert.equal(status,200);assert.equal(body.worker,'stale');
  const result=await workerHealth(database,{});
  assert.equal(result.ok,false);assert.equal(result.worker,'stale');
}));

test('the threshold comes from PLOT_WORKER_STALE_SECONDS',sqlOptions,()=>withDatabase(async database=>{
  await database.lease('twitch-worker','worker-1');
  await age(database,30);
  assert.equal((await worker(database)).body.worker,'active');
  assert.equal((await worker(database,{PLOT_WORKER_STALE_SECONDS:'10'})).body.worker,'stale');
  assert.equal((await worker(database,{PLOT_WORKER_STALE_SECONDS:'300'})).body.worker,'active');
  assert.equal((await worker(database,{PLOT_WORKER_STALE_SECONDS:'nope'})).body.worker,'active','an invalid value falls back to 60');
  await age(database,90);
  assert.equal((await worker(database,{PLOT_WORKER_STALE_SECONDS:'nope'})).body.worker,'stale');
  const result=await workerHealth(database,{PLOT_WORKER_STALE_SECONDS:'300'});
  assert.equal(result.ok,true);assert.equal(result.staleSeconds,300);
}));
