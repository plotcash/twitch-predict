import {test} from 'node:test';
import assert from 'node:assert/strict';
import {byteLiveConfig,counterSkip,usdcNeeds} from './live/byte-config.js';
import {usdcPackage} from './live/card-checkout.js';

const none={counterProfile:false};

test('invalid Byte live variables fail with the variable name and rule',()=>{
  const amountRule='must be a USDC amount of at least 0.1 with up to 6 decimals';
  for(const name of ['PLOT_LIVE_BYTE_AMOUNT','PLOT_LIVE_BYTE_COUNTER_AMOUNT','PLOT_LIVE_BYTE_BOUNTY'])
    for(const value of ['0.05','1.0000001','abc','-1','1,5',' 1'])
      assert.throws(()=>byteLiveConfig({[name]:value},none),{message:`${name} ${amountRule}`},`${name}=${value}`);
  for(const value of ['30','59','1801','120.5','abc'])
    assert.throws(()=>byteLiveConfig({PLOT_LIVE_BYTE_WINDOW:value},none),{message:'PLOT_LIVE_BYTE_WINDOW must be a whole number of seconds between 60 and 1800'},value);
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_AMOUNT:'0.1',PLOT_LIVE_BYTE_WINDOW:'60'},none).amount,'0.1');
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_AMOUNT:'2.123456',PLOT_LIVE_BYTE_WINDOW:'1800'},none).window,'1800');
});

test('Byte live defaults are 1 USDC, 1 USDC, min bounty and 300 s',()=>{
  assert.deepEqual(byteLiveConfig({},none),{amount:'1',counterAmount:'1',bounty:null,window:'300',counter:null});
  assert.deepEqual(byteLiveConfig({PLOT_LIVE_BYTE_BOUNTY:'',PLOT_COUNTER_CDP:''},none),{amount:'1',counterAmount:'1',bounty:null,window:'300',counter:null});
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_BOUNTY:'0.5'},none).bounty,'0.5');
});

test('the counterparty browser comes from PLOT_COUNTER_CDP first, then the counter profile',()=>{
  assert.deepEqual(byteLiveConfig({PLOT_COUNTER_CDP:'http://127.0.0.1:9403'},{counterProfile:true}).counter,{cdp:'http://127.0.0.1:9403'});
  assert.deepEqual(byteLiveConfig({},{counterProfile:true}).counter,{profile:true});
  assert.equal(byteLiveConfig({},none).counter,null);
});

test('without a counterparty account the resolution test is skipped with a clear message',()=>{
  assert.equal(counterSkip(byteLiveConfig({},none)),'Byte resolution skipped: no counterparty to bet on No (set emails.counter in the live accounts file, or PLOT_COUNTER_CDP)');
  assert.equal(counterSkip(byteLiveConfig({},{counterProfile:true})),null);
  assert.equal(counterSkip(byteLiveConfig({PLOT_COUNTER_CDP:'http://127.0.0.1:9403'},none)),null);
});

test('before a test the viewer needs its bet plus a bounty of at most the bet, the counterparty its bet',()=>{
  assert.deepEqual(usdcNeeds(byteLiveConfig({},none)),{viewer:2_000_000n,counter:1_000_000n});
  assert.deepEqual(usdcNeeds(byteLiveConfig({PLOT_LIVE_BYTE_AMOUNT:'2.5',PLOT_LIVE_BYTE_BOUNTY:'0.2',PLOT_LIVE_BYTE_COUNTER_AMOUNT:'0.1'},none)),{viewer:2_700_000n,counter:100_000n});
});

test('a bettor short of USDC buys the smallest Balance package that covers the gap',()=>{
  const packages=[5,10,20,50];
  assert.equal(usdcPackage(2_000_000n,2_000_000n,packages),null);
  assert.equal(usdcPackage(0n,2_000_000n,packages),5);
  assert.equal(usdcPackage(1_500_000n,7_000_000n,[50,20,10,5]),10);
  assert.equal(usdcPackage(0n,80_000_000n,packages),50);
  assert.throws(()=>usdcPackage(0n,1n,[]),{message:'the Buy USDC panel offers no amounts'});
});
