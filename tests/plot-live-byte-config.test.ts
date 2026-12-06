import {test} from 'node:test';
import assert from 'node:assert/strict';
import {byteLiveConfig,counterSkip} from './live/byte-config.js';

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
  assert.equal(counterSkip(byteLiveConfig({},none)),'Byte resolution skipped: sign in a second Plot viewer account to bet on No (PLOT_COUNTER_CDP, or the counter profile of npm run test:live:login)');
  assert.equal(counterSkip(byteLiveConfig({},{counterProfile:true})),null);
  assert.equal(counterSkip(byteLiveConfig({PLOT_COUNTER_CDP:'http://127.0.0.1:9403'},none)),null);
});
