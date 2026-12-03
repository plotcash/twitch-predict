import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {claimAvailable,predictionAvailable} from '../src/plot/plot-action-guards.js';
import type {PlotAccount} from '../src/plot/plot-account-client.js';
import type {PlotReadMarket} from '../src/plot/plot-read-client.js';
const account:PlotAccount={wallet:'w',balance:'600',readStatus:'finalized',positions:[{marketId:'m',optionId:'yes',optionIndex:0,sequence:'1',stake:'600',payout:'960',claimed:false,chainStatus:'resolved'}]};
const market:PlotReadMarket={id:'m',broadcasterId:'b',broadcasterLogin:null,broadcasterName:null,predictionId:'p',marketIdentity:'ab'.repeat(32),title:'Match',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'600'},{id:'no',label:'No',optionIndex:1,stake:'400'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerFee:null,treasuryFee:null,treasuryBps:200,streamerBps:200,closesAt:'2030-01-01',timeoutAt:'2030-01-02'};
test('prediction requires both sources open, finalized balance, and verified options',()=>{assert.equal(predictionAvailable(account,market),true);assert.equal(predictionAvailable({...account,balance:null},market),false);assert.equal(predictionAvailable(account,{...market,twitchStatus:'locked'}),false);assert.equal(predictionAvailable(account,{...market,treasuryBps:null}),false);assert.equal(predictionAvailable(account,{...market,options:[{...market.options[0],stake:null}]}),false);});
test('claim requires consistent terminal chain state and known nonzero payout',()=>{const resolved={...market,chainStatus:'resolved' as const,treasuryFee:'20',streamerFee:'20'};assert.equal(claimAvailable(account,resolved),true);assert.equal(claimAvailable(account,market),false);assert.equal(claimAvailable(account,{...resolved,treasuryFee:null}),false);assert.equal(claimAvailable({...account,readStatus:'confirming'},resolved),false);assert.equal(claimAvailable({...account,positions:[{...account.positions[0],payout:null}]},resolved),false);});

test('a market past its close time takes no bets even while still open on-chain',async()=>{
  const {marketPastClose}=await import('../src/plot/plot-action-guards.js');
  assert.equal(marketPastClose({closesAt:new Date(Date.now()-1000).toISOString()}),true);
  assert.equal(marketPastClose({closesAt:new Date(Date.now()+60_000).toISOString()}),false);
  assert.equal(marketPastClose({closesAt:'not a date'}),false);
});
