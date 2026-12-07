import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import {marketStreamHub} from '../src/cloud/market-stream.js';
import {providerRouter} from '../src/cloud/provider-router.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {MarketProviders} from '../src/markets/registry.js';
import type {MarketView} from '../src/markets/provider.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';

/** Lets pending promises settle; timers are mocked, setImmediate is not. */
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const event=(markets:unknown[])=>`event: markets\ndata: ${JSON.stringify({markets})}\n\n`;
function client(){const chunks:string[]=[];return {chunks,write:(chunk:string)=>{chunks.push(chunk);}};}
/** A market source whose answer the test sets, counting reads. */
function source(){
 const state={markets:[{id:'a'}] as unknown[],reads:0,fail:false,hold:null as Promise<void>|null};
 return {state,read:async()=>{state.reads++;if(state.hold)await state.hold;if(state.fail)throw new Error('database down');return state.markets;}};
}

test('the first client reads at once, a later one gets the last body without a read',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub(),{state,read}=source(),a=client(),b=client();
 hub.open('feed',read,a);
 assert.equal(state.reads,1);assert.deepEqual(a.chunks,[]);
 await settle();
 assert.deepEqual(a.chunks,[event([{id:'a'}])]);
 hub.open('feed',read,b);
 // Nothing is written synchronously: the route sends its headers first.
 assert.deepEqual(b.chunks,[]);
 await settle();
 assert.deepEqual(b.chunks,[event([{id:'a'}])]);assert.equal(state.reads,1);
});

test('each tick reads, and only a changed body is sent',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub(),{state,read}=source(),a=client(),b=client();
 hub.open('feed',read,a);hub.open('feed',read,b);await settle();
 t.mock.timers.tick(1000);await settle();
 assert.equal(state.reads,2);assert.equal(a.chunks.length,1);assert.equal(b.chunks.length,1);
 state.markets=[{id:'a'},{id:'b'}];
 t.mock.timers.tick(1000);await settle();
 assert.deepEqual(a.chunks.at(-1),event([{id:'a'},{id:'b'}]));assert.deepEqual(b.chunks.at(-1),event([{id:'a'},{id:'b'}]));
});

test('a slow read is not started again on the next tick',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub(),{state,read}=source(),a=client();
 let release!:()=>void;state.hold=new Promise(resolve=>{release=resolve;});
 hub.open('feed',read,a);
 t.mock.timers.tick(3000);await settle();
 assert.equal(state.reads,1);
 state.hold=null;release();await settle();
 assert.deepEqual(a.chunks,[event([{id:'a'}])]);
});

test('a failed read sends nothing and keeps the last body',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub(),{state,read}=source(),a=client(),b=client();
 hub.open('feed',read,a);await settle();
 state.fail=true;t.mock.timers.tick(1000);await settle();
 assert.equal(a.chunks.length,1);
 hub.open('feed',read,b);await settle();
 assert.deepEqual(b.chunks,[event([{id:'a'}])]);
});

test('a heartbeat goes to every client each 25 s, and only while there are clients',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub(),{read}=source(),a=client(),b=client();
 const closeA=hub.open('feed',read,a)!,closeB=hub.open('b:1',read,b)!;await settle();
 t.mock.timers.tick(25_000);await settle();
 assert.equal(a.chunks.filter(chunk=>chunk===': ping\n\n').length,1);assert.equal(b.chunks.filter(chunk=>chunk===': ping\n\n').length,1);
 closeA();closeB();
 t.mock.timers.tick(25_000);await settle();
 assert.equal(a.chunks.filter(chunk=>chunk===': ping\n\n').length,1);
});

test('closing the last client of a key stops its reads and forgets it',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub(),{state,read}=source(),a=client(),b=client();
 const closeA=hub.open('feed',read,a)!,closeB=hub.open('feed',read,b)!;await settle();
 closeA();closeA();
 assert.equal(hub.size(),1);
 t.mock.timers.tick(1000);await settle();assert.equal(state.reads,2);
 closeB();
 assert.equal(hub.size(),0);
 t.mock.timers.tick(10_000);await settle();assert.equal(state.reads,2);
 // The key was forgotten: a new client reads again instead of getting a stale body.
 hub.open('feed',read,client());assert.equal(state.reads,3);
});

test('past the global limit open refuses the client',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub({max:2}),{read}=source();
 const close=hub.open('feed',read,client())!;
 assert.ok(hub.open('b:1',read,client()));
 assert.equal(hub.open('b:2',read,client()),null);
 assert.equal(hub.size(),2);
 close();
 assert.ok(hub.open('b:2',read,client()));
});

test('a client that stops reading is cut off past the buffer limit, and the others keep the feed',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub({maxBuffered:100}),{state,read}=source();
 let buffered=0,destroyed=0;
 const slow={...client(),buffered:()=>buffered,destroy:()=>{destroyed++;}},fast=client();
 const closeSlow=hub.open('feed',read,slow)!;hub.open('feed',read,fast);await settle();
 assert.equal(destroyed,0);assert.equal(hub.size(),2);
 buffered=101;state.markets=[{id:'b'}];
 t.mock.timers.tick(1000);await settle();
 assert.equal(destroyed,1);assert.equal(hub.size(),1);
 // Its response's own close comes after and changes nothing.
 closeSlow();assert.equal(hub.size(),1);
 state.markets=[{id:'c'}];
 t.mock.timers.tick(25_000);await settle();
 assert.equal(slow.chunks.length,2);assert.ok(fast.chunks.includes(': ping\n\n'));assert.ok(fast.chunks.includes(event([{id:'c'}])));
});

test('closeAll ends every stream, stops its timers and refuses new ones',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const hub=marketStreamHub(),{state,read}=source();
 let ended=0;const a={...client(),end:()=>{ended++;}},b={...client(),end:()=>{ended++;}};
 const closeA=hub.open('feed',read,a)!;hub.open('b:1',read,b);await settle();
 const reads=state.reads,written=a.chunks.length;
 hub.closeAll();
 assert.equal(ended,2);assert.equal(hub.size(),0);
 // The response's own close comes after and changes nothing.
 closeA();assert.equal(hub.size(),0);
 t.mock.timers.tick(60_000);await settle();
 assert.equal(state.reads,reads);assert.equal(a.chunks.length,written);
 assert.equal(hub.open('feed',read,client()),null);
});

/** Reads one SSE event (up to the blank line) from a streamed response. */
async function firstEvent(response:Response){
 const reader=response.body!.getReader(),decoder=new TextDecoder();let text='';
 while(!text.includes('\n\n')){const {value,done}=await reader.read();if(done)break;text+=decoder.decode(value,{stream:true});}
 reader.releaseLock();
 return text.slice(0,text.indexOf('\n\n')+2);
}
const providers=()=>new MarketProviders(fixtureProvider({config:{id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana'},marketIdentity:twitchMarketHash}));
const insert=(database:Parameters<Parameters<typeof withDatabase>[0]>[0],prediction:string)=>database.query(
 `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title)
  VALUES($1,'123',$2,'wallet','["o1","o2"]',now()+interval '1 hour',now()+interval '1 day','Who wins?')`,[database.namespace,prediction]);
/** The feed lists only markets with a stored view. */
const stored=(database:Parameters<Parameters<typeof withDatabase>[0]>[0],prediction:string)=>database.query(
 'INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) VALUES($1,$2,$3,$4)',[database.namespace,'123',prediction,JSON.stringify(view)]);
const view:MarketView={chainStatus:'open',options:[{id:'o1',optionIndex:0,stake:'4'},{id:'o2',optionIndex:1,stake:'6'}],streamerBps:0,treasuryBps:0,streamerFee:'0',treasuryFee:'0'};

test('GET /markets/stream sends the same body as GET /markets, unbuffered',sqlOptions,()=>withDatabase(async database=>{
 await insert(database,'plot-live');await stored(database,'plot-live');
 const app=cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl,PLOT_NAMESPACE:database.namespace},providers());
 await withServer(app,async url=>{
  const abort=new AbortController();
  const response=await fetch(`${url}/api/plot/v1/markets/stream`,{signal:abort.signal});
  try{
   assert.equal(response.status,200);
   assert.match(response.headers.get('content-type')??'',/^text\/event-stream/);
   assert.equal(response.headers.get('cache-control'),'no-cache, no-transform');
   assert.equal(response.headers.get('x-accel-buffering'),'no');
   assert.equal(response.headers.get('content-encoding'),null);
   const chunk=await firstEvent(response);
   const feed=await (await fetch(`${url}/api/plot/v1/markets`)).text();
   assert.equal(chunk,`event: markets\ndata: ${feed}\n\n`);
   assert.deepEqual(JSON.parse(feed).markets.map((m:{id:string})=>m.id),['123:plot-live']);
  }finally{abort.abort();}
  assert.equal((await fetch(`${url}/api/plot/v1/markets/stream?ids=bad`)).status,400);
 });
}));

test('GET /markets/stream serves only the feed: other scopes get 400 and open no feed of their own',sqlOptions,()=>withDatabase(async(database,accounts)=>{
 const base=marketStreamHub(),keys=new Set<string>();
 // Each distinct key would be one more database read per second.
 const hub={...base,open:(...args:Parameters<typeof base.open>)=>{keys.add(args[0]);return base.open(...args);}};
 const app=express().use('/api/plot/v1',providerRouter(providers(),database,accounts,{marketStreams:hub}));
 await withServer(app,async url=>{
  const aborts:AbortController[]=[];
  try{
   for(const query of ['','?v=1','?v=2']){
    const abort=new AbortController();aborts.push(abort);
    const response=await fetch(`${url}/api/plot/v1/markets/stream${query}`,{signal:abort.signal});
    assert.equal(response.status,200);await firstEvent(response);
   }
   for(let i=0;i<50;i++){
    for(const query of [`?plotBroadcaster=${i}`,`?ids=chan:p${i}`]){
     const refused=await fetch(`${url}/api/plot/v1/markets/stream${query}`);
     assert.equal(refused.status,400,query);assert.deepEqual(await refused.json(),{error:'Markets unavailable'});
    }
   }
   assert.deepEqual([...keys],['feed']);assert.equal(base.size(),3);
  }finally{for(const abort of aborts)abort.abort();base.closeAll();}
 });
}));

test('GET /markets/stream answers 429 past the limit and frees the slot when the client leaves',sqlOptions,()=>withDatabase(async(database,accounts)=>{
 const hub=marketStreamHub({max:1});
 const app=express().use('/api/plot/v1',providerRouter(providers(),database,accounts,{marketStreams:hub}));
 await withServer(app,async url=>{
  const abort=new AbortController();
  const open=await fetch(`${url}/api/plot/v1/markets/stream`,{signal:abort.signal});
  assert.equal(open.status,200);await firstEvent(open);
  const refused=await fetch(`${url}/api/plot/v1/markets/stream`);
  assert.equal(refused.status,429);assert.equal(refused.headers.get('retry-after'),'30');
  assert.deepEqual(await refused.json(),{error:'Too many streams'});
  abort.abort();
  for(let i=0;i<100&&hub.size()>0;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(hub.size(),0);
 });
}));

test('after closeAll the server closes at once with a stream open',sqlOptions,()=>withDatabase(async(database,accounts)=>{
 const hub=marketStreamHub();
 const server=express().use('/api/plot/v1',providerRouter(providers(),database,accounts,{marketStreams:hub})).listen(0,'127.0.0.1');
 await once(server,'listening');
 const response=await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1/markets/stream`);
 await firstEvent(response);
 const started=Date.now();
 hub.closeAll();
 await new Promise(resolve=>server.close(resolve));
 assert.ok(Date.now()-started<1000,`server.close took ${Date.now()-started} ms`);
 // The client sees the stream end, so the browser reconnects (or falls back to polling).
 const reader=response.body!.getReader();let done=false;
 while(!done)({done}=await reader.read());
}));
