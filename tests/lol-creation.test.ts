import {test,afterEach} from 'node:test';
import {strict as assert} from 'node:assert';
import type {Database} from '../src/cloud/database.js';
import {LolCreation,describeError,sanitizeErrorMessage,type LolCreationSources} from '../src/cloud/lol-creation.js';
import {OpggLiveGame} from '../src/lol/opgg-live.js';

const settings={accounts:[{riotId:'Jankos#EUW',region:'EUW'}],autoOpen:true,durationSeconds:60};
const row=(channel:string)=>({channel,twitch_id:'42',display_name:channel,settings,revision:1,last_opened_at:null,last_closes_at:null,market_ids:[]});
const fakeDatabase=(channels:string[],config:(channel:string)=>unknown=row)=>({
 namespace:'test',
 query:async(sql:string,params:unknown[]=[])=>({rows:sql.includes('SELECT channel FROM')?channels.map(channel=>({channel})):[config(String(params[1]))]}),
}) as unknown as Database;
const live=(extra:object={})=>({live:true,gameId:'21779',login:'a',id:'42',...extra});
const sources=(extra:Partial<LolCreationSources>={}):LolCreationSources=>({
 live:{status:async()=>({inGame:true as const,fetchedAt:new Date()}) as never},
 history:{recentMatches:async()=>[]},
 stream:{info:async()=>live() as never},
 ...extra,
});
const spy=(method:'error'|'warn')=>{
 const calls:string[]=[];
 const original=console[method];
 console[method]=((message:string)=>{calls.push(String(message));}) as never;
 restores.push(()=>{console[method]=original;});
 return calls;
};
const restores:(()=>void)[]=[];
afterEach(()=>{while(restores.length)restores.pop()!();});
const run=async()=>true;

test('sanitizes secrets from error messages',()=>{
 const text=sanitizeErrorMessage('fail https://user:pw@host.io/x?api_key=abc123 Bearer sk_live_9 token=xyz '+'A'.repeat(40));
 for(const secret of ['user:pw','abc123','sk_live_9','xyz','AAAAAAAA'])assert.ok(!text.includes(secret),secret);
 assert.ok(sanitizeErrorMessage('x'.repeat(1000)).length<=300);
});

test('redacts prefixed keys and Basic credentials',()=>{
 const text=sanitizeErrorMessage('client_secret=s1 refresh_token=r2 x-api-key: k3 Basic dXNlcjpwdw== authorization: Basic b4');
 for(const secret of ['s1','r2','k3','dXNlcjpwdw','b4'])assert.ok(!text.includes(secret),secret);
});
test('describeError uses constructor for generic names and keeps a short code',()=>{
 class DbError extends Error{code='57P01';}
 const generic=new Error('x');generic.name='error';
 assert.deepEqual(describeError(new DbError('down')),{errorType:'DbError',code:'57P01',message:'down'});
 assert.equal(describeError(generic).errorType,'Error');
});

test('logs channel and cause without secrets and keeps ticking other channels',async()=>{
 const errors=spy('error');
 const seen:string[]=[];
 const creation=new LolCreation(fakeDatabase(['a','b']),sources());
 (creation as unknown as {create:()=>Promise<unknown>}).create=async function(channel:string){
  seen.push(channel);
  if(channel==='a')throw new RangeError('db down password=hunter2 https://u:p@h/x?token=zzz');
  return {status:'disabled'};
 } as never;
 await creation.tick(run);
 assert.deepEqual(seen,['a','b']);
 assert.equal(errors.length,1);
 const entry=JSON.parse(errors[0]);
 assert.equal(entry.event,'lol_market_creation_failed');
 assert.equal(entry.channel,'a');
 assert.equal(entry.errorType,'RangeError');
 assert.match(entry.message,/db down/);
 assert.ok(!/hunter2|u:p|zzz/.test(errors[0]));
});

test('upstream failures return a status and warn once',async()=>{
 const errors=spy('error'),warns=spy('warn');
 const failing=new LolCreation(fakeDatabase(['a']),sources({stream:{info:async()=>{throw new Error('twitch 503');}}}));
 assert.deepEqual(await failing.create('a',true),{status:'upstream_unavailable',source:'twitch',cause:{errorType:'Error',message:'twitch 503'}});
 await failing.tick(run);await failing.tick(run);
 assert.equal(errors.length,0);
 assert.equal(warns.length,1);
 const warn=JSON.parse(warns[0]);
 assert.equal(warn.channel,'a');assert.equal(warn.source,'twitch');assert.equal(warn.message,'twitch 503');
});

test('one OP.GG account error returns upstream_unavailable instead of throwing',async()=>{
 const two={...settings,accounts:[...settings.accounts,{riotId:'Other#EUW',region:'EUW'}]};
 let calls=0;
 const creation=new LolCreation(fakeDatabase(['a'],channel=>({...row(channel),settings:two})),sources({live:{status:async()=>{
  if(calls++===1)throw new Error('opgg 502');
  return {inGame:false as const,fetchedAt:new Date()};
 }}}));
 const result=await creation.create('a',true);
 assert.equal(result.status,'upstream_unavailable');assert.equal('source' in result&&result.source,'opgg');
});

test('an unavailable OP.GG payload skips the tick silently and keeps the breaker closed',async()=>{
 const errors=spy('error'),warns=spy('warn');
 let calls=0,unavailable=true;
 const opgg=new OpggLiveGame(async()=>{
  calls++;
  const data=unavailable?{unavailable:true}:'$undefined';
  return new Response(`<script>self.__next_f.push([1,${JSON.stringify(JSON.stringify({initialResult:{data,fetchedAt:Date.now()}}))}])</script>`,{status:200,headers:{'content-type':'text/html'}});
 },{failureThreshold:1,cooldownMs:30_000,retryDelayMs:0,sleep:async()=>{}});
 const creation=new LolCreation(fakeDatabase(['a']),sources({live:opgg}));
 assert.deepEqual(await creation.create('a',true),{status:'match_in_progress_or_unknown'});
 await creation.tick(run);
 assert.equal(calls,2,'one request per tick, no retry');
 assert.equal(errors.length,0);assert.equal(warns.length,0);
 unavailable=false;
 assert.equal((await opgg.status({gameName:'Jankos',tagLine:'EUW'},'EUW')).inGame,false,'the breaker stayed closed');
});

test('an open OP.GG breaker stops paying timeouts for every channel in a tick',async()=>{
 spy('warn');
 let calls=0;
 const opgg=new OpggLiveGame(async()=>{calls++;throw new Error('opgg hang');},{failureThreshold:3,retryDelayMs:0,sleep:async()=>{}});
 const creation=new LolCreation(fakeDatabase(['a','b','c']),sources({live:opgg,stream:{info:async channel=>({...live(),login:channel}) as never}}));
 await creation.tick(run);
 assert.equal(calls,3);
 await creation.tick(run);
 assert.equal(calls,3);
});

test('deduped upstream warnings emit a periodic suppressed count',async(t)=>{
 const warns=spy('warn');
 t.mock.timers.enable({apis:['Date'],now:1_000_000_000_000});
 const creation=new LolCreation(fakeDatabase(['a']),sources({live:{status:async()=>{
  throw new Error('opgg down token=supersecret');
 }}}));
 await creation.tick(run);
 assert.equal(warns.length,1);
 const first=JSON.parse(warns[0]);
 assert.equal(first.event,'lol_market_creation_upstream_unavailable');
 assert.equal(first.source,'opgg');
 assert.ok(!warns[0].includes('supersecret'));
 t.mock.timers.tick(60_000);
 await creation.tick(run);
 assert.equal(warns.length,1,'a repeat inside the dedupe window is silent');
 t.mock.timers.tick(4*60_000);
 await creation.tick(run);
 assert.equal(warns.length,2);
 const summary=JSON.parse(warns[1]);
 assert.equal(summary.event,'lol_market_creation_upstream_unavailable_summary');
 assert.equal(summary.channel,'a');
 assert.equal(summary.source,'opgg');
 assert.equal(summary.suppressed,2);
 assert.ok(!warns[1].includes('supersecret'));
 t.mock.timers.tick(60_000);
 await creation.tick(run);
 assert.equal(warns.length,2);
 t.mock.timers.tick(4*60_000);
 await creation.tick(run);
 assert.equal(warns.length,3);
 assert.equal(JSON.parse(warns[2]).suppressed,2,'the summary count resets every period');
 t.mock.timers.tick(30*60_000);
 await creation.tick(run);
 assert.equal(warns.length,4);
 assert.equal(JSON.parse(warns[3]).event,'lol_market_creation_upstream_unavailable','the dedupe window expires');
});

test('deduped failures emit a periodic suppressed count without secrets',async(t)=>{
 const errors=spy('error');
 t.mock.timers.enable({apis:['Date'],now:1_000_000_000_000});
 const creation=new LolCreation(fakeDatabase(['a']),sources());
 (creation as unknown as {create:()=>Promise<unknown>}).create=async function(){
  throw new RangeError('db down password=hunter2 token=zzz');
 } as never;
 await creation.tick(run);
 assert.equal(errors.length,1);
 t.mock.timers.tick(5*60_000);
 await creation.tick(run);
 assert.equal(errors.length,2);
 const summary=JSON.parse(errors[1]);
 assert.equal(summary.event,'lol_market_creation_failed_summary');
 assert.equal(summary.channel,'a');
 assert.equal(summary.errorType,'RangeError');
 assert.equal(summary.suppressed,1);
 assert.ok(!errors[1].includes('hunter2')&&!errors[1].includes('zzz'));
});

test('flushes a pending suppressed count when the dedupe window ends',async(t)=>{
 const warns=spy('warn');
 t.mock.timers.enable({apis:['Date'],now:1_000_000_000_000});
 const creation=new LolCreation(fakeDatabase(['a']),sources({live:{status:async()=>{
  throw new Error('opgg down');
 }}}));
 await creation.tick(run);
 t.mock.timers.tick(60_000);
 await creation.tick(run);
 assert.equal(warns.length,1);
 t.mock.timers.tick(30*60_000);
 await creation.tick(run);
 assert.equal(warns.length,3);
 const summary=JSON.parse(warns[1]);
 assert.equal(summary.event,'lol_market_creation_upstream_unavailable_summary');
 assert.equal(summary.suppressed,1);
 assert.equal(JSON.parse(warns[2]).event,'lol_market_creation_upstream_unavailable');
});

test('flushes a pending suppressed count when the error clears',async(t)=>{
 const warns=spy('warn');
 t.mock.timers.enable({apis:['Date'],now:1_000_000_000_000});
 let failing=true;
 const creation=new LolCreation(fakeDatabase(['a']),sources({
  live:{status:async()=>{if(failing)throw new Error('opgg down');return {inGame:false,fetchedAt:new Date()};}},
  stream:{info:async channel=>({...live(),login:channel,live:failing}) as never},
 }));
 await creation.tick(run);
 t.mock.timers.tick(60_000);
 await creation.tick(run);
 assert.equal(warns.length,1);
 failing=false;
 await creation.tick(run);
 assert.equal(warns.length,2);
 const summary=JSON.parse(warns[1]);
 assert.equal(summary.event,'lol_market_creation_upstream_unavailable_summary');
 assert.equal(summary.channel,'a');
 assert.equal(summary.source,'opgg');
 assert.equal(summary.suppressed,1);
});

test('a 404 probe on one channel closes the breaker so the next channel reaches OP.GG',async()=>{
 const warns=spy('warn'),errors=spy('error');
 let now=1_000,calls=0,recovered=false;
 const urls:string[]=[];
 const opgg=new OpggLiveGame(async url=>{
  calls++;urls.push(String(url));
  if(!recovered)throw new Error('opgg timeout');
  if(String(url).includes('/Renamed-OLD/'))return new Response('missing',{status:404});
  return new Response(`<script>self.__next_f.push([1,${JSON.stringify(JSON.stringify({initialResult:{data:'$undefined',fetchedAt:1}}))}])</script>`,{status:200,headers:{'content-type':'text/html'}});
 },{failureThreshold:2,cooldownMs:30_000,retryDelayMs:0,sleep:async()=>{},now:()=>now});
 const config=(channel:string)=>({...row(channel),settings:{...settings,accounts:[{riotId:channel==='aaa'?'Renamed#OLD':'Jankos#EUW',region:'EUW'}]}});
 const creation=new LolCreation(fakeDatabase(['aaa','bbb'],config),sources({live:opgg,stream:{info:async channel=>({...live(),login:channel}) as never}}));
 await creation.tick(run);
 assert.equal(calls,2,'the outage opens the breaker on the first channel');
 recovered=true;now+=30_000;
 await creation.tick(run);
 assert.equal(calls,4,'the 404 probe closes the breaker and bbb reaches OP.GG');
 assert.match(urls[2],/\/Renamed-OLD\/ingame$/);
 assert.match(urls[3],/\/Jankos-EUW\/ingame$/);
 assert.ok(warns.length>=1&&errors.length===0);
});
