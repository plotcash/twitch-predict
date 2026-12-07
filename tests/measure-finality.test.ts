import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {measureFinality,run,type FinalityConnection} from '../scripts/measure-finality.js';

type Entry={signature:string;confirmationStatus:string;err?:unknown};
/** Fake chain and clock: `sleep` advances time; each signature finalizes `finalizeAfter` ms after the poll that first listed it. */
function fake(listings:Entry[][],finalized:(signature:string,time:number)=>boolean){
 let time=0;const calls={sigs:0,statuses:0,other:[] as string[]};
 const connection=new Proxy({
  getSignaturesForAddress:async()=>{const list=listings[Math.min(calls.sigs,listings.length-1)];calls.sigs++;return list.map(e=>({...e,slot:1,blockTime:0}));},
  getSignatureStatuses:async(signatures:string[])=>{calls.statuses++;return {context:{slot:1},value:signatures.map(s=>({slot:1,confirmations:null,err:null,confirmationStatus:finalized(s,time)?'finalized':'confirmed'}))};},
 },{get:(target,key)=>{if(!(key in target)){calls.other.push(String(key));}return (target as Record<string|symbol,unknown>)[key];}}) as unknown as FinalityConnection;
 return {connection,calls,now:()=>time,sleep:async(ms:number)=>{time+=ms;}};
}
const program=Keypair.generate().publicKey;

test('measures confirmed to finalized deltas and skips signatures first seen finalized',async()=>{
 // Poll 0 at t=0 lists nothing; poll 1 at t=100 lists a (confirmed) and f (already finalized); b appears at t=200. a finalizes at t>=500, b at t>=800.
 const at:Record<string,number>={a:500,b:800};
 const chain=fake([[],[{signature:'a',confirmationStatus:'confirmed'},{signature:'f',confirmationStatus:'finalized'}],[{signature:'a',confirmationStatus:'confirmed'},{signature:'b',confirmationStatus:'confirmed'},{signature:'f',confirmationStatus:'finalized'}]],(s,t)=>t>=at[s]);
 const result=await measureFinality(chain.connection,program,{samples:2,pollMs:100,timeoutMs:10_000,now:chain.now,sleep:chain.sleep});
 // a: seen t=100, observed finalized at t=500; b: seen t=200, observed at t=800.
 assert.deepEqual(result.deltas,[400,600]);
 assert.equal(result.median,400);
 assert.equal(result.p95,600);
 assert.equal(result.max,600);
 assert.deepEqual(chain.calls.other,[],'only getSignaturesForAddress and getSignatureStatuses are used');
});

test('signatures already listed on the first poll are not measured: their confirmed time is unknown',async()=>{
 // old was confirmed before the script started and finalizes at t>=100; a first shows at t=100 and finalizes at t>=400.
 const at:Record<string,number>={old:100,a:400};
 const chain=fake([[{signature:'old',confirmationStatus:'confirmed'}],[{signature:'old',confirmationStatus:'confirmed'},{signature:'a',confirmationStatus:'confirmed'}]],(s,t)=>t>=at[s]);
 const result=await measureFinality(chain.connection,program,{samples:1,pollMs:100,timeoutMs:10_000,now:chain.now,sleep:chain.sleep});
 assert.deepEqual(result.deltas,[300]);
});

test('respects samples and stops at the timeout with what it has',async()=>{
 const few=fake([[],[{signature:'a',confirmationStatus:'confirmed'},{signature:'b',confirmationStatus:'confirmed'},{signature:'c',confirmationStatus:'confirmed'}]],()=>true);
 assert.equal((await measureFinality(few.connection,program,{samples:2,pollMs:50,timeoutMs:1000,now:few.now,sleep:few.sleep})).deltas.length,2);
 const never=fake([[],[{signature:'a',confirmationStatus:'confirmed'}]],()=>false);
 const result=await measureFinality(never.connection,program,{samples:5,pollMs:100,timeoutMs:1000,now:never.now,sleep:never.sleep});
 assert.deepEqual(result,{deltas:[],median:null,p95:null,max:null});
 assert.ok(never.now()>=1000&&never.now()<=1100);
});

test('ignores failed signatures',async()=>{
 const chain=fake([[],[{signature:'bad',confirmationStatus:'confirmed',err:{InstructionError:[0,'x']}}]],()=>true);
 const result=await measureFinality(chain.connection,program,{samples:1,pollMs:100,timeoutMs:500,now:chain.now,sleep:chain.sleep});
 assert.deepEqual(result.deltas,[]);
 assert.equal(chain.calls.statuses,0);
});

test('without --rpc it prints the usage and sets a non-zero exit code',async()=>{
 const previous=process.exitCode;let out='';
 try{
  await run([],text=>{out+=text;},()=>{throw new Error('must not connect');});
  assert.equal(process.exitCode,1);
  assert.match(out,/Usage:.*--rpc/);
 }finally{process.exitCode=previous;}
});
