import {test,afterEach} from 'node:test';
import {strict as assert} from 'node:assert';
import type {Database} from '../src/cloud/database.js';
import {LolCreation,sanitizeErrorMessage,type LolCreationSources} from '../src/cloud/lol-creation.js';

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

test('logs channel and cause without secrets and keeps ticking other channels',async()=>{
 const errors=spy('error');
 const seen:string[]=[];
 const creation=new LolCreation(fakeDatabase(['a','b']),sources({stream:{info:async(channel:string)=>{
  seen.push(channel);
  if(channel==='a')throw new TypeError('x');
  return live({login:'b'}) as never;
 }}}));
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
 assert.deepEqual(await failing.create('a',true),{status:'upstream_unavailable'});
 await failing.tick(run);await failing.tick(run);
 assert.equal(errors.length,0);
 assert.equal(warns.length,1);
 assert.equal(JSON.parse(warns[0]).channel,'a');
});

test('one OP.GG account error returns upstream_unavailable instead of throwing',async()=>{
 const two={...settings,accounts:[...settings.accounts,{riotId:'Other#EUW',region:'EUW'}]};
 let calls=0;
 const creation=new LolCreation(fakeDatabase(['a'],channel=>({...row(channel),settings:two})),sources({live:{status:async()=>{
  if(calls++===1)throw new Error('opgg 502');
  return {inGame:false as const,fetchedAt:new Date()};
 }}}));
 assert.deepEqual(await creation.create('a',true),{status:'upstream_unavailable'});
});
