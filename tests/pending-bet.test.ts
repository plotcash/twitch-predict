import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shownBet,withPendingBet} from '../src/plot/pending-bet.js';
import type {PlotAccount} from '../src/plot/plot-account-client.js';
import type {IntentState} from '../src/plot/plot-intent-client.js';
import type {PlotReadMarket} from '../src/plot/plot-read-client.js';

const market=(yes:string|null='300',no:string|null='200'):PlotReadMarket=>({id:'channel:rain',broadcasterId:'channel',broadcasterLogin:'channel',broadcasterName:'Channel',predictionId:'rain',marketIdentity:'5'.repeat(64),title:'Will it rain?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:yes},{id:'no',label:'No',optionIndex:1,stake:no}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'});
const other:PlotReadMarket={...market(),id:'channel:snow',predictionId:'snow',marketIdentity:'6'.repeat(64),title:'Will it snow?'};
type Position=PlotAccount['positions'][number];
const position=(stake:string):Position=>({marketId:'channel:rain',optionId:'yes',optionIndex:0,sequence:'1',stake,payout:null,claimed:false,chainStatus:'open'});
const account=(positions:Position[]=[],readStatus:PlotAccount['readStatus']='finalized'):PlotAccount=>({wallet:'wallet',balance:'3000',readStatus,positions});
const intent=(stage:IntentState['stage'],shown:IntentState['shown']|null={marketId:'channel:rain',optionId:'yes',stakeBefore:'0',poolBefore:'300'}):IntentState=>({key:'k',id:'intent',request:{wallet:'wallet',operation:'place_prediction',parameters:{marketIdentity:'5'.repeat(64),option:0,amount:'100',sequence:'0'}},stage,...(shown?{shown}:{})});
const pool=(markets:PlotReadMarket[])=>markets[0].options.map(o=>o.stake);

test('shownBet records the stake and the pool the card showed when the bet was prepared',()=>{
 assert.deepEqual(shownBet(market(),account(),'yes'),{marketId:'channel:rain',optionId:'yes',stakeBefore:'0',poolBefore:'300'});
 assert.deepEqual(shownBet(market('300'),account([position('50')]),'yes'),{marketId:'channel:rain',optionId:'yes',stakeBefore:'50',poolBefore:'300'});
 assert.deepEqual(shownBet(market(null),account(),'yes').poolBefore,'0');
});

test('a submitted bet shows in the pool and as a confirming position, and nothing else changes',()=>{
 const markets=[market(),other],before=account();
 const shown=withPendingBet(markets,before,intent('submitted'));
 assert.deepEqual(pool(shown.markets),['400','200']);
 assert.equal(shown.markets[1],other);
 assert.deepEqual(shown.account?.positions,[{marketId:'channel:rain',optionId:'yes',optionIndex:0,sequence:'0',stake:'100',payout:null,claimed:false,chainStatus:'open',pending:true}]);
 // Confirmed is not spendable: the balance, its read status and the wallet stay those of the finalized read.
 assert.equal(shown.account?.balance,'3000');assert.equal(shown.account?.readStatus,'finalized');assert.equal(shown.account?.wallet,'wallet');
 // The inputs are not mutated.
 assert.deepEqual(pool(markets),['300','200']);assert.deepEqual(before.positions,[]);
});

test('a finalized bet keeps its floor without saying it is confirming',()=>{
 const shown=withPendingBet([market()],account(),intent('confirmed'));
 assert.deepEqual(pool(shown.markets),['400','200']);
 assert.equal(shown.account?.positions[0].stake,'100');assert.equal(shown.account?.positions[0].pending,undefined);
 // Once the finalized account has it, the read is shown as is.
 const read=withPendingBet([market('400')],account([position('100')]),intent('confirmed'));
 assert.deepEqual(read.account?.positions,[position('100')]);
});

test('a bet that never lands, an unsigned one, a legacy state or a claim show nothing',()=>{
 const markets=[market()],before=account();
 for(const state of [intent('failed'),intent('expired_absent'),intent('submitting'),intent('prepared'),intent('submitted',null),{...intent('submitted'),request:{wallet:'wallet',operation:'claim' as const,parameters:{marketIdentity:'5'.repeat(64)}}},null]){
  const shown=withPendingBet(markets,before,state);
  assert.equal(shown.markets,markets);assert.equal(shown.account,before);
 }
});

test('a market missing from the feed adds nothing anywhere',()=>{
 const markets=[other],before=account();
 const shown=withPendingBet(markets,before,intent('submitted'));
 assert.equal(shown.markets,markets);assert.equal(shown.account,before);
});

test('the feed or the account already counting the bet is never counted twice',()=>{
 // The confirmed feed has it, the finalized account does not yet.
 let shown=withPendingBet([market('400')],account(),intent('submitted'));
 assert.deepEqual(pool(shown.markets),['400','200']);assert.equal(shown.account?.positions[0].stake,'100');
 // A Byte account read while confirming already has the position.
 shown=withPendingBet([market('400')],account([position('100')],'confirming'),intent('submitted'));
 assert.equal(shown.account?.positions.length,1);assert.equal(shown.account?.positions[0].stake,'100');assert.equal(shown.account?.positions[0].pending,true);assert.equal(shown.account?.readStatus,'confirming');
 // A second bet on the same option adds to the earlier stake once.
 shown=withPendingBet([market('400')],account([position('50')]),intent('submitted',{marketId:'channel:rain',optionId:'yes',stakeBefore:'50',poolBefore:'350'}));
 assert.equal(shown.account?.positions[0].stake,'150');assert.deepEqual(pool(shown.markets),['450','200']);
});

test('others betting meanwhile never push the pool above what was really bet',()=>{
 // Before: 300 on Yes. Ours adds 100 and someone else adds 40.
 assert.deepEqual(pool(withPendingBet([market('340')],account(),intent('submitted')).markets),['400','200']);
 assert.deepEqual(pool(withPendingBet([market('440')],account(),intent('submitted')).markets),['440','200']);
});

test('an option whose pool is not confirmed yet stays unknown',()=>{
 assert.deepEqual(pool(withPendingBet([market(null)],account(),intent('submitted')).markets),[null,'200']);
});

test('without an account only the pool is shown',()=>{
 const shown=withPendingBet([market()],null,intent('submitted'));
 assert.equal(shown.account,null);assert.deepEqual(pool(shown.markets),['400','200']);
});

test('a corrupted saved operation shows nothing instead of breaking the feed',()=>{
 const markets=[market()],before=account();
 const shown=withPendingBet(markets,before,intent('submitted',{marketId:'channel:rain',optionId:'yes',stakeBefore:'x',poolBefore:'300'}));
 assert.equal(shown.markets,markets);assert.equal(shown.account,before);
});
