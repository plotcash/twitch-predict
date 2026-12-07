import test from 'node:test';
import assert from 'node:assert/strict';
import {marketStage,optionStakeLabel} from '../src/ui/plot-streamer-manager.js';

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

const DAY=24*60*60*1000;
const stageOf=(m:{twitchStatus:'open'|'locked'|'resolved'|'canceled';chainStatus:'open'|'locked'|'resolved'|'canceled'|null;closesAt:string})=>marketStage({...m,winnerId:null,options:[]});
const future=()=>new Date(Date.now()+10*60_000).toISOString(),past=()=>new Date(Date.now()-DAY/24).toISOString();

test('marketStage: Creating while it can still be created',()=>{
 const stage=stageOf({twitchStatus:'open',chainStatus:null,closesAt:future()});
 assert.equal(stage.badge,'Creating');assert.equal(stage.pending,true);assert.match(stage.note,/Creating the market/);
});

test('marketStage: Not created once canceled or past close',()=>{
 const note='This market was never created. No bets were taken.';
 for(const [label,m] of [
  ['canceled with a future close',{twitchStatus:'canceled',chainStatus:null,closesAt:future()}],
  ['open past its close',{twitchStatus:'open',chainStatus:null,closesAt:past()}],
  ['canceled past its close',{twitchStatus:'canceled',chainStatus:null,closesAt:past()}],
 ] as const)assert.deepEqual(stageOf(m),{badge:'Not created',note,pending:false},label);
});

test('marketStage: a created market keeps its stage even past close',()=>{
 assert.equal(stageOf({twitchStatus:'open',chainStatus:'open',closesAt:future()}).badge,'Bets open');
 assert.equal(stageOf({twitchStatus:'open',chainStatus:'open',closesAt:past()}).badge,'Bets open');
});
