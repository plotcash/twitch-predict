import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import express from 'express';
import {Accounts} from '../src/cloud/accounts.js';
import {cloudApp} from '../src/cloud/app.js';
import {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {providerRouter} from '../src/cloud/provider-router.js';
import type {MarketView} from '../src/markets/provider.js';
import {MarketProviders} from '../src/markets/registry.js';
import {parsePlotMarkets} from '../src/plot/plot-read-client.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';

/** A PLOT provider that records any chain read: the feed must never make one. */
function offline(){
  const calls:string[]=[];
  const provider=fixtureProvider({config:{id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana'},marketIdentity:twitchMarketHash,
    marketView:async()=>{calls.push('marketView');throw new Error('network read');},
    marketViews:async()=>{calls.push('marketViews');throw new Error('network read');}});
  return {providers:new MarketProviders(provider),calls};
}
async function serve(database:Database,providers:MarketProviders,work:(get:(query?:string)=>Promise<{status:number;body:unknown}>)=>Promise<void>){
  const server=cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl,PLOT_NAMESPACE:database.namespace},providers).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1/markets`;
  try{await work(async(query='')=>{const response=await fetch(base+query);return {status:response.status,body:await response.json()};});}
  finally{await new Promise(resolve=>server.close(resolve));}
}
const insert=(database:Database,broadcaster:string,prediction:string,o:{settledHoursAgo?:number}={})=>database.query(
  `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,chain_settled_at,title)
   VALUES($1,$2,$3,'wallet','["o1","o2"]',now()+($4*interval '1 hour'),now()+interval '1 day',$5,'Who wins?')`,
  [database.namespace,broadcaster,prediction,o.settledHoursAgo===undefined?1:-o.settledHoursAgo,o.settledHoursAgo===undefined?null:new Date()]);
/** The feed lists only markets with a stored view. */
const stored=(database:Database,broadcaster:string,prediction:string)=>database.query(
  'INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) VALUES($1,$2,$3,$4)',[database.namespace,broadcaster,prediction,JSON.stringify({...view,chainStatus:'open'})]);
const view:MarketView={chainStatus:'canceled',options:[{id:'o1',optionIndex:0,stake:'4'},{id:'o2',optionIndex:1,stake:'6'}],streamerBps:0,treasuryBps:0,streamerFee:'0',treasuryFee:'0'};
const ids=(body:unknown)=>parsePlotMarkets(body).map(market=>market.id).sort();

test('GET /markets: feed, plotBroadcaster and ids keep the response shape, without the network',sqlOptions,()=>withDatabase(async database=>{
  const {providers,calls}=offline();
  await insert(database,'123','plot-live');await insert(database,'123','helix-live');await insert(database,'456','plot-other');
  for(const [broadcaster,prediction] of [['123','plot-live'],['123','helix-live'],['456','plot-other']])await stored(database,broadcaster,prediction);
  await insert(database,'123','plot-old',{settledHoursAgo:72});
  await database.query('INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,final) VALUES($1,$2,$3,$4,true)',[database.namespace,'123','plot-old',JSON.stringify(view)]);
  await serve(database,providers,async get=>{
    const feed=await get();
    assert.equal(feed.status,200);
    assert.deepEqual(ids(feed.body),['123:helix-live','123:plot-live','456:plot-other']);
    const channel=await get('?plotBroadcaster=123');
    assert.equal(channel.status,200);
    assert.deepEqual(ids(channel.body),['123:plot-live','123:plot-old']);
    const chosen=await get(`?ids=${encodeURIComponent('123:plot-old')},${encodeURIComponent('456:plot-other')},123:missing,123:plot-old`);
    assert.equal(chosen.status,200);
    assert.deepEqual(ids(chosen.body),['123:plot-old','456:plot-other']);
    const old=parsePlotMarkets(chosen.body).find(market=>market.id==='123:plot-old')!;
    assert.equal(old.chainStatus,'canceled');
    assert.deepEqual(old.options.map(option=>option.stake),['4','6']);
    // A prediction id may hold ':' itself: the id splits at the first one.
    await insert(database,'789','p:b');
    assert.deepEqual(ids((await get('?ids=789%3Ap%3Ab')).body),['789:p:b']);
  });
  assert.deepEqual(calls,[]);
}));

test('GET /markets with no live or recent market answers an empty feed',sqlOptions,()=>withDatabase(async database=>{
  await insert(database,'123','plot-old',{settledHoursAgo:3});
  await serve(database,offline().providers,async get=>{
    assert.deepEqual(await get(),{status:200,body:{markets:[]}});
  });
}));

test('GET /markets validates ?ids=',sqlOptions,()=>withDatabase(async database=>{
  await insert(database,'123','plot-live');
  await serve(database,offline().providers,async get=>{
    const many=Array.from({length:101},(_,i)=>`123:plot-${i}`).join(',');
    for(const query of ['?ids=','?ids=123','?ids=123:','?ids=:plot-live','?ids=1%202:plot','?ids=123:plot-live,','?ids=123:plot-live&ids=123:plot-other',`?ids=${many}`,
      '?ids=123:plot-live&plotBroadcaster=123','?plotBroadcaster=abc',`?ids=${'1'.repeat(129)}:p`]){
      assert.deepEqual(await get(query),{status:400,body:{error:'Markets unavailable'}},query);
    }
    assert.equal((await get(`?ids=${Array.from({length:100},(_,i)=>`123:plot-${i}`).join(',')}`)).status,200);
  });
}));

test('GET /markets answers 503 when the database is down',sqlOptions,async()=>{
  // The router alone: the app's request limit also reads the database and answers its own 503 first.
  const down=new Database(testDatabaseUrl!,`test-${randomUUID()}`,{env:{}});await down.close();
  const server=express().use('/api/plot/v1',providerRouter(offline().providers,down,new Accounts(down))).listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const response=await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1/markets`);
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{error:'Markets unavailable'});
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('GET /markets caches each scope for 1 s',sqlOptions,()=>withDatabase(async database=>{
  await serve(database,offline().providers,async get=>{
    assert.deepEqual((await get()).body,{markets:[]});
    assert.deepEqual((await get('?plotBroadcaster=123')).body,{markets:[]});
    await insert(database,'123','plot-new');await stored(database,'123','plot-new');
    assert.deepEqual((await get()).body,{markets:[]},'still cached');
    assert.deepEqual((await get('?plotBroadcaster=123')).body,{markets:[]},'still cached');
    assert.deepEqual(ids((await get('?ids=123:plot-new')).body),['123:plot-new'],'another key reads the database');
    await new Promise(resolve=>setTimeout(resolve,1100));
    assert.deepEqual(ids((await get()).body),['123:plot-new']);
    assert.deepEqual(ids((await get('?plotBroadcaster=123')).body),['123:plot-new']);
  });
}));
