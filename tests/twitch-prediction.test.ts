import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoPrediction } from './fixtures/prediction.js';
import { parseTwitchPrediction } from '../src/twitch-prediction.js';
test('preserves native Twitch totals, timings, winner, and IDs',()=>{
  const p=demoPrediction();const parsed=parseTwitchPrediction({...p,lockedAt:null,endedAt:null,winningOutcome:{id:'victory'},outcomes:p.outcomes.map(o=>({...o,color:'BLUE',totalPoints:12,totalUsers:2}))},'PGL');
  assert.equal(parsed.channel,'pgl');assert.equal(parsed.winningOutcomeId,'victory');assert.equal(parsed.createdAt,p.createdAt);assert.deepEqual(parsed.outcomes.map(o=>[o.id,o.totalPoints,o.totalUsers]),p.outcomes.map(o=>[o.id,12,2]));
});
test('untrusted prediction input is rejected before storage or market creation',()=>{
  assert.throws(()=>parseTwitchPrediction({...demoPrediction(),outcomes:[{id:'a',title:'A',totalPoints:-1}]},'pgl'));
});
