import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertPlaced,betOutcome,crossmintFailure,stakeLabel} from './live/bet-step.js';

const probe=(count:number,text='')=>({count:async()=>count,first:()=>({innerText:async()=>text})});
const transactions='https://staging.crossmint.com/api/2025-06-09/wallets/x/transactions';

test('an error alert means the bet failed, even next to a stake',async()=>{
  assert.equal(await betOutcome(probe(1,'  Could not prepare the operation: x \n'),probe(1)),'failed: Could not prepare the operation: x');
});

test('the bet is placed only when the stake label is shown',async()=>{
  assert.equal(await betOutcome(probe(0),probe(1)),'placed');
  assert.equal(await betOutcome(probe(0),probe(0)),'waiting');
  assert.equal(stakeLabel('1000'),'you bet 1,000 PLOT');
  assert.equal(stakeLabel('50'),'you bet 50 PLOT');
});

test('assertPlaced reports the alert text',()=>{
  assert.throws(()=>assertPlaced('failed: boom','you bet 50 PLOT',180),{message:/^bet failed: boom$/});
  assert.doesNotThrow(()=>assertPlaced('placed','you bet 50 PLOT',180));
});

test('a bet still waiting at the deadline fails with a clear message',()=>{
  assert.throws(()=>assertPlaced('waiting','you bet 50 PLOT',180),(error:unknown)=>{
    assert.ok(error instanceof Error);
    for(const part of ['180 s','you bet 50 PLOT','no error appeared'])assert.ok(error.message.includes(part),error.message);
    return true;
  });
});

test('a Crossmint transaction error keeps its status and body on one line',async()=>{
  const body=`{"error":\n"TRANSACTION_EXPIRED",\n  "detail":"${'x'.repeat(600)}"}`;
  const line=await crossmintFailure(transactions,400,async()=>body);
  assert.ok(line!==null&&line.startsWith('crossmint 400 '),String(line));
  assert.ok(!line.includes('\n'));
  assert.ok(line.slice('crossmint 400 '.length).length<=500);
});

test('other responses are ignored without reading the body',async()=>{
  let reads=0;
  const body=async()=>{reads++;return 'boom';};
  assert.equal(await crossmintFailure(transactions,200,body),null);
  assert.equal(await crossmintFailure('https://plot.cash/api/plot/v1/managed-intents',500,body),null);
  assert.equal(reads,0);
});
