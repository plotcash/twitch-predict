import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AutoClaims} from '../src/plot/auto-claim.js';
import type {PlotAccount} from '../src/plot/plot-account-client.js';
import type {PlotReadMarket} from '../src/plot/plot-read-client.js';

const ids=['a','b'];
const account={wallet:'w',balance:'0',readStatus:'finalized',positions:ids.map(marketId=>({marketId,optionId:'yes',optionIndex:0,sequence:'1',stake:'1',payout:'2',claimed:false,chainStatus:'resolved'}))} as PlotAccount;
const markets=ids.map(id=>({id,chainStatus:'resolved',treasuryFee:'0',streamerFee:'0'})) as unknown as PlotReadMarket[];
const ok=async()=>{},fail=async()=>{throw new Error('no');};

test('collects one payout at a time',async()=>{
 const claims=new AutoClaims();let finish!:()=>void;
 const work=claims.collect('a',{prepare:ok,sign:()=>new Promise<void>(resolve=>{finish=resolve;}),sent:()=>true},0);
 assert.equal(claims.next(account,markets,0),null);
 await Promise.resolve();await Promise.resolve();finish();await work;
 assert.equal(claims.next(account,markets,0),'b');assert.equal(claims.progress('a'),'collecting');
});

test('a server failure is retried later, each time after a longer wait',async()=>{
 const claims=new AutoClaims(),only={...account,positions:account.positions.slice(0,1)};
 await claims.collect('a',{prepare:fail,sign:fail,sent:()=>false},0);
 assert.equal(claims.progress('a'),'retrying');
 assert.equal(claims.next(only,markets,29_999),null);assert.equal(claims.next(only,markets,30_000),'a');
 await claims.collect('a',{prepare:fail,sign:fail,sent:()=>false},30_000);
 assert.equal(claims.next(only,markets,89_999),null);assert.equal(claims.next(only,markets,90_000),'a');
});

test('a declined signature is never asked again until the user retries; a sent one is not declined',async()=>{
 const claims=new AutoClaims(),only={...account,positions:account.positions.slice(0,1)};
 await claims.collect('a',{prepare:ok,sign:fail,sent:()=>false},0);
 assert.equal(claims.next(only,markets,1e12),null);assert.equal(claims.declined(only,markets),true);
 claims.retryDeclined();assert.equal(claims.next(only,markets,0),'a');
 await claims.collect('a',{prepare:ok,sign:fail,sent:()=>true},0);
 assert.equal(claims.declined(only,markets),false);
});
