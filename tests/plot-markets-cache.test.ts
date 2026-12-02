import {test} from 'node:test';
import assert from 'node:assert/strict';
import {marketReadHandler} from '../src/cloud/plot/router.js';

const row={broadcaster:'1',broadcaster_login:'streamer',broadcaster_name:'Streamer',prediction:'plot-a',title:'Win?',outcomes:['yes','no'],outcome_labels:{yes:'Yes',no:'No'},phase:'open',winner:null,closes_at:new Date(1_000_000),timeout_at:new Date(2_000_000)};
const call=async(handler:ReturnType<typeof marketReadHandler>,query:Record<string,string>={})=>{
 let status=200,body:unknown;const res={status(code:number){status=code;return res;},json(value:unknown){body=value;return res;}};
 await handler({query} as never,res as never);return {status,body:body as {markets?:unknown[]}};
};

test('the market list is shared for the cache window and chain reads are not repeated',async()=>{
 let queries=0,chainReads=0;
 const pool={query:async()=>{queries++;return {rows:[row]};}};
 const chain=async()=>{chainReads++;return {chainStatus:'open',options:[{id:'yes',optionIndex:0,stake:'1'},{id:'no',optionIndex:1,stake:'2'}],streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null};};
 const handler=marketReadHandler(pool as never,'ns',chain as never,undefined,{cacheMs:60_000});
 const [a,b]=await Promise.all([call(handler),call(handler)]);
 assert.equal(a.status,200);assert.deepEqual(a.body,b.body);assert.equal(queries,1);assert.equal(chainReads,1);
 await call(handler,{plotBroadcaster:'1'});assert.equal(queries,2,'each channel filter has its own entry');
});

test('a failed read is not cached and caching is off by default',async()=>{
 let queries=0,fail=true;
 const pool={query:async()=>{queries++;if(fail)throw new Error('db down');return {rows:[]};}};
 const cached=marketReadHandler(pool as never,'ns',undefined,undefined,{cacheMs:60_000});
 assert.equal((await call(cached)).status,503);fail=false;
 assert.equal((await call(cached)).status,200);assert.equal(queries,2);
 const uncached=marketReadHandler(pool as never,'ns');
 await call(uncached);await call(uncached);assert.equal(queries,4);
});
