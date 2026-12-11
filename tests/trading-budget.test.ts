import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {tradingBudget} from '../src/cloud/trading-budget.js';

const MINUTE=60_000;

test('the shared budget: every call that reaches the source counts, refused by the source or not',()=>{
 let now=0;
 const budget=tradingBudget({rpm:5,now:()=>now});
 const sent=[...Array(5)].map(()=>budget.take('main'));
 assert.ok(sent.every(place=>place!==null));
 // CoinGecko answered 429 and 503: both used a call of the minute, so none of the five places comes back.
 for(const place of sent)budget.release(place,{sent:true});
 budget.limited(30_000);
 assert.equal(budget.sent(),5);
 assert.equal(budget.take('resolve'),null,'the sixth call of the minute may not go out');
 now+=MINUTE;
 assert.equal(budget.take('resolve')!==null,true);
});

test('the shared budget: only a call refused locally, before the source, gives its place back',()=>{
 const now=0;
 const budget=tradingBudget({rpm:2,now:()=>now});
 const first=budget.take('main')!;
 budget.release(first,{sent:false});
 assert.equal(budget.sent(),0,'a call that never reached CoinGecko took no place');
 const second=budget.take('main')!;
 const third=budget.take('main')!;
 // A refusal belongs to its own call: settling the second one never frees the third call's place.
 assert.deepEqual([second,third].map(place=>place!==null),[true,true]);
 budget.release(third,{sent:true});
 assert.equal(budget.sent(),2,'the refused-by-the-source call kept its place');
 budget.release(second,{sent:false});
 assert.equal(budget.sent(),1,'the first call, already released, is gone; the source-refused one stays');
});

test('the shared budget: optional work never takes a place the required work may need, nor sends during a wait',()=>{
 let now=0;
 const budget=tradingBudget({rpm:5,now:()=>now});
 for(let i=0;i<4;i++)assert.notEqual(budget.take('main'),null);
 assert.equal(budget.take('optional'),null,'the last place is for creation, chat or resolution');
 assert.notEqual(budget.take('resolve'),null,'and the resolve tier takes it');
 now+=MINUTE;
 budget.limited(7_000);
 assert.equal(budget.take('optional'),null,'nothing optional while a 429 is waited out');
 assert.notEqual(budget.take('main'),null,'required work keeps its own client handling of the wait');
 now+=7_001;
 assert.notEqual(budget.take('optional'),null);
 now+=MINUTE;
 budget.failing(5_000);
 assert.equal(budget.take('optional'),null,'nor during a server-error backoff');
 assert.equal(budget.free(),0);
 now+=5_001;
 assert.ok(budget.free()>0);
});

test('the shared budget: at 5 RPM every call that went out fills the minute, required work or not',()=>{
 let now=0;
 const budget=tradingBudget({rpm:5,now:()=>now});
 for(let i=0;i<4;i++)budget.take('main');
 assert.equal(budget.take('optional'),null,'optional work never takes the last place of the minute');
 const decides=budget.take('resolve');
 assert.notEqual(decides,null,'the resolution takes the last place');
 assert.equal(budget.free(),0);
 assert.equal(budget.take('resolve'),null,'the minute is the whole quota: nothing goes past it');
 assert.equal(budget.take('main'),null);
 now+=MINUTE-1;
 assert.equal(budget.take('resolve'),null,'the minute is strictly rolling');
 now+=1;
 assert.notEqual(budget.take('resolve'),null);
});
