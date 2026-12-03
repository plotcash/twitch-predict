import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {PlotReadMarket} from '../src/plot/plot-read-client.js';
import {PlotMarketCard} from '../src/ui/components/plot-market-card.js';
import {IncentiveResult,incentiveProgress,type MarketIncentive} from '../src/ui/components/optimistic-incentive.js';

const market:PlotReadMarket={id:'m',broadcasterId:'b',broadcasterLogin:'ramitapai',broadcasterName:'ramitapai',predictionId:'p',marketIdentity:'ab'.repeat(32),title:'Wins the next game?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2048'},{id:'no',label:'No',optionIndex:1,stake:'1152'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerFee:null,treasuryFee:null,treasuryBps:200,streamerBps:200,closesAt:'2099-01-01T00:00:00Z',timeoutAt:'2099-01-02T00:00:00Z'};
const incentive:MarketIncentive={outcomeId:'yes',amount:'135000000',goal:'200000000',backers:9};
const card=(props:Record<string,unknown>)=>renderToStaticMarkup(createElement(PlotMarketCard,{market,onChoose:()=>{},...props}));

test('the market card shows nothing about a bounty unless the server sends one',()=>{
 assert.doesNotMatch(card({}),/phone-incentive/);
});

test('a bounty from the server shows amount, goal and progress in USDC, under the pool bar and before the options',()=>{
 const html=card({incentive});
 assert.match(html,/Yes bounty/);
 assert.match(html,/<strong>135<\/strong> \/ 200 USDC/);
 assert.match(html,/aria-label="135 of 200 USDC"/);
 assert.ok(html.indexOf('phone-pool-split')<html.indexOf('phone-incentive')&&html.indexOf('phone-incentive')<html.indexOf('phone-outcomes'));
});

test('there is no Add button without a handler, so nothing is offered that cannot run',()=>{
 assert.doesNotMatch(card({incentive}),/phone-incentive-add/);
 assert.match(card({incentive,onAddIncentive:()=>{}}),/phone-incentive-add/);
});

test('goal progress is computed in bigint and capped at 100 %',()=>{
 assert.equal(incentiveProgress(incentive),67.5);
 assert.equal(incentiveProgress({...incentive,amount:'230000000'}),100);
 assert.equal(incentiveProgress({...incentive,goal:undefined}),null);
});

test('the settled bounty says who collects it, or that it was not paid, in words',()=>{
 const render=(winnerId:string)=>renderToStaticMarkup(createElement(IncentiveResult,{incentive,outcomeTitle:'Yes',channel:'ramitapai',winnerId}));
 assert.match(render('yes'),/135 USDC → @ramitapai/);
 assert.match(render('no'),/Not paid · Yes lost/);
});
