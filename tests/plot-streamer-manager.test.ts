import test from 'node:test';
import assert from 'node:assert/strict';
import {optionStakeLabel} from '../src/ui/plot-streamer-manager.js';

const usdc={id:'usdc',symbol:'USDC',decimals:6};

test('optionStakeLabel shows Byte pools in USDC',()=>{
 assert.equal(optionStakeLabel('1000000',usdc),'1 USDC');
 assert.equal(optionStakeLabel('250000',usdc),'0.25 USDC');
 assert.equal(optionStakeLabel(null,usdc),null);
});

test('optionStakeLabel keeps PLOT when the market has no asset',()=>{
 assert.equal(optionStakeLabel('100',undefined),'100 PLOT');
 assert.equal(optionStakeLabel('1000',undefined),'1,000 PLOT');
});
