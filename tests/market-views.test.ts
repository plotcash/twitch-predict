import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Database} from '../src/cloud/database.js';
import type {MarketReference,MarketView,MarketViewRead} from '../src/markets/provider.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

type Answer=(refs:MarketReference[])=>Promise<MarketViewRead[]>;
/** A provider whose batched read answers whatever the test sets, and records every call. */
function source(id:string){
  const calls:string[][]=[];
  let answer:Answer=async refs=>refs.map(()=>({status:'unavailable'}));
  const provider=fixtureProvider({config:{...fixtureProvider().config,id},marketViews:refs=>{calls.push(refs.map(ref=>ref.prediction));return answer(refs);}});
  return {provider,calls,answer:(next:Answer)=>{answer=next;},all:(read:MarketViewRead)=>{answer=async refs=>refs.map(()=>read);}};
}
const view=(chainStatus:string,stake:string):MarketView=>({chainStatus,options:[{id:'o1',optionIndex:0,stake},{id:'o2',optionIndex:1,stake:'0'}],streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null});
const market=(database:Database,prediction:string,o:{provider?:string;settled?:boolean}={})=>database.query(
  `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,chain_settled_at)
   VALUES($1,'123',$2,'wallet','["o1","o2"]',now()+interval '10 minutes',now()+interval '1 hour',$3,$4)`,
  [database.namespace,prediction,o.provider??'a',o.settled?new Date():null]);
const rows=async(database:Database)=>Object.fromEntries((await database.query<{prediction:string;view:MarketView|null;final:boolean;observed_at:Date}>(
  'SELECT prediction,view,final,observed_at FROM plot_private.plot_market_views WHERE namespace=$1',[database.namespace])).rows.map(row=>[row.prediction,row]));

test('a final view is not read again, not even by a new instance',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),providers=new MarketProviders(a.provider);
  // Only a settled market is read in finalized, the only read that can make its view final.
  await market(database,'done',{settled:true});await market(database,'live');
  a.answer(async refs=>refs.map(ref=>({status:'view',view:view(ref.prediction==='done'?'canceled':'open','5')})));
  const refresh=marketViewRefresher(database,providers);
  await refresh();
  const first=await rows(database);
  assert.equal(first.done.final,true);assert.deepEqual(first.done.view,view('canceled','5'));
  assert.equal(first.live.final,false);
  a.calls.length=0;
  await refresh();
  await marketViewRefresher(database,providers)();
  assert.deepEqual(a.calls,[['live'],['live']]);
}));

test('a chain change is written on the next cycle',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),refresh=marketViewRefresher(database,new MarketProviders(a.provider));
  await market(database,'m');
  a.all({status:'view',view:view('open','5')});await refresh();
  assert.deepEqual((await rows(database)).m.view,view('open','5'));
  a.all({status:'view',view:view('locked','9')});await refresh();
  assert.deepEqual((await rows(database)).m.view,view('locked','9'));
}));

test('unavailable, a rejected batch and a timeout keep the view; a read in flight is not stacked',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),b=source('b'),providers=new MarketProviders(a.provider,[b.provider]);
  await market(database,'ma');await market(database,'mb',{provider:'b'});
  a.all({status:'view',view:view('open','5')});b.all({status:'view',view:view('open','7')});
  await marketViewRefresher(database,providers)();
  const before=await rows(database);
  const refresh=marketViewRefresher(database,providers,{timeoutMs:50});
  a.all({status:'unavailable'});await refresh();
  assert.deepEqual((await rows(database)).ma,before.ma);
  a.answer(async()=>{throw new Error('rpc down');});await refresh();
  assert.deepEqual((await rows(database)).ma,before.ma);
  let release!:(reads:MarketViewRead[])=>void;
  a.answer(()=>new Promise(resolve=>{release=resolve;}));
  a.calls.length=0;b.calls.length=0;
  await refresh();
  assert.deepEqual((await rows(database)).ma,before.ma,'a timeout writes nothing');
  await refresh();
  assert.deepEqual(a.calls,[['ma']],'the hung read is not asked again while it is in flight');
  assert.deepEqual(b.calls,[['mb'],['mb']],'the other provider keeps its cycles');
  release([{status:'view',view:view('locked','8')}]);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual((await rows(database)).ma,before.ma,'a late answer is not written');
  a.all({status:'view',view:view('locked','9')});await refresh();
  assert.deepEqual(a.calls,[['ma'],['ma']],'once settled, the provider is read again');
  assert.deepEqual((await rows(database)).ma.view,view('locked','9'));
}));

test('a read that never settles frees its provider after the in-flight cap',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),refresh=marketViewRefresher(database,new MarketProviders(a.provider),{timeoutMs:20,inFlightMs:150});
  await market(database,'m');
  let late!:(reads:MarketViewRead[])=>void;
  a.answer(()=>new Promise(resolve=>{late=resolve;})); // stands for a read that never settles
  await refresh();await refresh();
  assert.deepEqual(a.calls,[['m']],'not asked again while in flight');
  await new Promise(resolve=>setTimeout(resolve,200));
  a.all({status:'view',view:view('open','4')});await refresh();
  assert.deepEqual(a.calls,[['m'],['m']],'asked again once the cap passed');
  assert.deepEqual((await rows(database)).m.view,view('open','4'));
  late([{status:'view',view:view('locked','8')}]);await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual((await rows(database)).m.view,view('open','4'),'the late answer of the released read is not written');
}));

test('markets without a view come first, then the oldest view, so a slow provider does not starve the same ones',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),refresh=marketViewRefresher(database,new MarketProviders(a.provider));
  await market(database,'fresh');await market(database,'stale');
  a.all({status:'view',view:view('open','5')});await refresh();
  await database.query(`UPDATE plot_private.plot_market_views SET observed_at=now()-CASE prediction WHEN 'stale' THEN interval '30 seconds' ELSE interval '5 seconds' END WHERE namespace=$1`,[database.namespace]);
  await market(database,'blank');
  a.calls.length=0;await refresh();
  assert.deepEqual(a.calls,[['blank','stale','fresh']]);
}));

test('invalid clears the view without making it final; absent is final only once settled',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),refresh=marketViewRefresher(database,new MarketProviders(a.provider));
  await market(database,'bad');await market(database,'gone',{settled:true});await market(database,'soon');
  a.all({status:'view',view:view('open','5')});await refresh();
  // The settled market waits 60 s before it is read again.
  await database.query(`UPDATE plot_private.plot_market_views SET observed_at=now()-interval '61 seconds' WHERE namespace=$1`,[database.namespace]);
  a.answer(async refs=>refs.map(ref=>ref.prediction==='bad'?{status:'invalid'}:{status:'absent'}));await refresh();
  const after=await rows(database);
  assert.deepEqual([after.bad.view,after.bad.final],[null,false]);
  assert.deepEqual([after.gone.view,after.gone.final],[null,true]);
  assert.deepEqual([after.soon.view,after.soon.final],[null,false]);
}));

test('a settled market that is not final is read again only after 60 s',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),refresh=marketViewRefresher(database,new MarketProviders(a.provider));
  await market(database,'settled',{settled:true});await market(database,'live');
  a.all({status:'invalid'});await refresh();
  a.calls.length=0;await refresh();
  assert.deepEqual(a.calls,[['live']]);
  await database.query(`UPDATE plot_private.plot_market_views SET observed_at=now()-interval '61 seconds' WHERE namespace=$1 AND prediction='settled'`,[database.namespace]);
  a.calls.length=0;await refresh();
  assert.deepEqual([...a.calls].sort(),[['live'],['settled']],'confirmed and finalized markets are read apart');
}));

test('a retired provider is skipped; a lost lease writes nothing; one batch per provider',sqlOptions,()=>withDatabase(async database=>{
  const a=source('a'),refresh=marketViewRefresher(database,new MarketProviders(a.provider));
  await market(database,'old',{provider:'retired'});
  for(const name of ['m1','m2','m3','m4','m5'])await market(database,name);
  a.all({status:'view',view:view('open','5')});
  await refresh(async()=>false);
  assert.deepEqual(await rows(database),{},'without the lease nothing is written');
  a.calls.length=0;await refresh(async()=>true);
  assert.equal(a.calls.length,1);assert.deepEqual([...a.calls[0]].sort(),['m1','m2','m3','m4','m5']);
  const written=await rows(database);
  assert.deepEqual(Object.keys(written).sort(),['m1','m2','m3','m4','m5']);
}));

test('a provider is logged once when it goes down and once when it recovers',sqlOptions,t=>withDatabase(async database=>{
  const errors=t.mock.method(console,'error',()=>{}),infos=t.mock.method(console,'info',()=>{});
  const a=source('a'),refresh=marketViewRefresher(database,new MarketProviders(a.provider),{timeoutMs:50});
  await market(database,'m');
  a.all({status:'unavailable'});await refresh();await refresh();
  a.answer(async()=>{throw new Error('down');});await refresh();
  assert.deepEqual(errors.mock.calls.map(call=>call.arguments),[['market-view-worker: a unavailable']]);
  a.all({status:'view',view:view('open','1')});await refresh();await refresh();
  assert.deepEqual(infos.mock.calls.map(call=>call.arguments),[['market-view-worker: a recovered']]);
}));

test('a provider is not logged down and up every cycle when only one of its commitments fails',sqlOptions,t=>withDatabase(async database=>{
  const errors=t.mock.method(console,'error',()=>{}),infos=t.mock.method(console,'info',()=>{});
  let bothDown=false;
  // The confirmed read answers; the finalized one does not, so its market keeps no view and is read every cycle.
  const provider=fixtureProvider({config:{...fixtureProvider().config,id:'a'},marketViews:async(refs,o)=>refs.map(()=>o?.commitment==='finalized'||bothDown?{status:'unavailable'}:{status:'view',view:view('open','5')})});
  const refresh=marketViewRefresher(database,new MarketProviders(provider),{timeoutMs:50});
  await market(database,'live');await market(database,'settled',{settled:true});
  await refresh();await refresh();await refresh();
  assert.deepEqual(errors.mock.calls.map(call=>call.arguments),[],'one commitment answered, so the provider is up');
  assert.deepEqual(infos.mock.calls.map(call=>call.arguments),[]);
  // Both commitments failing is one outage, logged once.
  bothDown=true;
  await refresh();await refresh();
  assert.deepEqual(errors.mock.calls.map(call=>call.arguments),[['market-view-worker: a unavailable']]);
}));

test('a market not yet settled is read in confirmed and never made final; a settled one is read in finalized',sqlOptions,()=>withDatabase(async database=>{
  const calls:[string|undefined,string[]][]=[];
  let hang=false;
  const provider=fixtureProvider({config:{...fixtureProvider().config,id:'a'},marketViews:async(refs,o)=>{
    calls.push([o?.commitment,refs.map(ref=>ref.prediction)]);
    if(hang&&o?.commitment==='confirmed')return new Promise<MarketViewRead[]>(()=>{}); // a confirmed read that never answers
    return refs.map(()=>({status:'view',view:view('resolved','5')}));
  }});
  const refresh=marketViewRefresher(database,new MarketProviders(provider),{timeoutMs:50});
  await market(database,'live');await market(database,'settled',{settled:true});
  await refresh();
  assert.deepEqual(calls.sort(),[['confirmed',['live']],['finalized',['settled']]]);
  const after=await rows(database);
  assert.deepEqual([after.live.view,after.live.final],[view('resolved','5'),false],'a confirmed read is never final, not even resolved');
  assert.deepEqual([after.settled.view,after.settled.final],[view('resolved','5'),true]);
  // The confirmed and the finalized reads of one provider are in flight on their own: a hung one does not hold the other.
  hang=true;await market(database,'later',{settled:true});
  calls.length=0;await refresh();
  assert.deepEqual(calls.sort(),[['confirmed',['live']],['finalized',['later']]]);
  assert.equal((await rows(database)).later.final,true,'the finalized read is written while the confirmed one hangs');
  await market(database,'last',{settled:true});
  calls.length=0;await refresh();
  assert.deepEqual(calls,[['finalized',['last']]],'the hung confirmed read is not stacked');
}));
