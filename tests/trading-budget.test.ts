import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {tradingBudget} from '../src/cloud/trading-budget.js';

const MINUTE=60_000;

test('the shared budget: a sliding minute of calls, and the optional read never takes the last place',()=>{
 let now=0;
 const budget=tradingBudget({rpm:5,now:()=>now});
 assert.deepEqual([budget.take('main'),budget.take('main'),budget.take('main')],[true,true,true]);
 assert.equal(budget.take('optional'),true,'the first of the two free places goes to the optional work');
 assert.equal(budget.take('optional'),false,'the last place is always the resolution one');
 assert.equal(budget.take('main'),true);
 assert.equal(budget.sent(),5);
 assert.equal(budget.take('optional'),false);
 now+=MINUTE+1;
 assert.equal(budget.sent(),0,'the minute slid');
 assert.equal(budget.take('optional'),true);
});

test('the shared budget: only what the source served counts, and a 429 or a 5xx closes the minute to the optional work',()=>{
 let now=0;
 const budget=tradingBudget({rpm:2,now:()=>now});
 budget.take('main');
 budget.settled({ok:false,reason:'rate_limited',status:429,retryAfterMs:30_000});
 assert.equal(budget.sent(),0,'a refused call took no place, so a refused market is not blocked by its own failure');
 budget.take('main');
 budget.settled({ok:false,reason:'upstream',status:503});
 assert.equal(budget.sent(),0);
 budget.take('main');
 budget.settled({ok:true});
 assert.equal(budget.sent(),1);
 now+=MINUTE+1;
 budget.take('optional');
 budget.settled({ok:false,reason:'rate_limited',status:429,retryAfterMs:30_000});
 budget.blocked(30_000);
 assert.equal(budget.take('optional'),false,'nothing optional while the minute waits out the 429');
 assert.equal(budget.take('main'),true,'the resolution still may ask');
 now+=30_000;
 const fresh=tradingBudget({rpm:2,now:()=>now});
 fresh.blocked(30_000);
 now+=30_001;
 assert.equal(fresh.take('optional'),true,'once the wait is over the optional work may ask again');
});

test('the shared budget: the configured quota is the whole minute at the smallest plans',()=>{
 const now=0;
 const publicAtFive=tradingBudget({rpm:5,now:()=>now});
 for(let i=0;i<4;i++)assert.equal(publicAtFive.take('main'),true);
 assert.equal(publicAtFive.take('optional'),false,'one place stays for the resolution at 5 RPM');
 assert.equal(publicAtFive.take('main'),true,'and the resolution takes it');
 const edge=tradingBudget({rpm:1,now:()=>now});
 assert.equal(edge.take('optional'),false);
 assert.equal(edge.take('main'),true);
});
