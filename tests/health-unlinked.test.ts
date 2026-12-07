import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';

const config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};
const MINUTE=60_000,HOUR=60*MINUTE;
const insert=async(database:Database,prediction:string,ageMs:number,o:{namespace?:string}={})=>{
  const closes=new Date(Date.now()+HOUR);
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,created_at)
    VALUES($1,'123',$2,'wallet','["o1","o2"]',$3,$4,'byte-usdc-devnet',$5)`,
  [o.namespace??database.namespace,prediction,closes,new Date(closes.getTime()+HOUR),new Date(Date.now()-ageMs)]);
};
const view=(database:Database,prediction:string)=>database.query(
  `INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,observed_at) VALUES($1,'123',$2,'{"status":"open"}'::jsonb,now())`,
  [database.namespace,prediction]);
const health=(base:string)=>fetch(base+'/api/health').then(async response=>({status:response.status,body:await response.json() as Record<string,unknown>}));

test('health counts unlinked markets created 5 min to 24 h ago',sqlOptions,()=>withDatabase(async database=>{
  await insert(database,'unlinked-1h',HOUR);
  await insert(database,'unlinked-1min',MINUTE);
  await insert(database,'unlinked-2d',48*HOUR);
  await insert(database,'linked-1h',HOUR);await view(database,'linked-1h');
  await insert(database,'other-namespace',HOUR,{namespace:`${database.namespace}-other`});
  try{await withServer(cloudApp(database,config,fixtureProvider()),async base=>{
    const {status,body}=await health(base);
    assert.equal(status,200);
    assert.equal(body.ok,true);
    assert.equal(body.unlinkedMarkets,1);
    assert.equal(body.sourceError,null,'without a worker_status row the count is still present');
    assert.deepEqual(Object.keys(body).filter(key=>/id|title|prediction/i.test(key)),[]);
    assert.doesNotMatch(JSON.stringify(body),/unlinked-1h|linked-1h|123/);
  });}finally{await database.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[`${database.namespace}-other`]);}
}));

test('health reports zero unlinked markets on an empty database',sqlOptions,()=>withDatabase(async database=>{
  await withServer(cloudApp(database,config,fixtureProvider()),async base=>{
    const {body}=await health(base);
    assert.equal(body.ok,true);assert.equal(body.unlinkedMarkets,0);
  });
}));
