import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {PlotAccount} from '../src/plot/plot-account-client.js';
import type {PlotIncentives,PlotReadMarket} from '../src/plot/plot-read-client.js';
import type {IncentiveQuote} from '../src/markets/provider.js';
import {PlotMarketCard} from '../src/ui/components/plot-market-card.js';
import {PlotResolutionCard} from '../src/ui/components/plot-resolution-card.js';
import {BetSheet} from '../src/ui/components/bet-sheet.js';
import {IncentiveResult,IncentiveSheet,incentiveAlert,shownIncentives,usdcAsset,type MarketIncentive} from '../src/ui/components/optimistic-incentive.js';

const venue={by:'Byte',account:'ATVmyWd5wa2CqZx3sJ5hYdCm5Cq3iE5mPvvpz2B3xUmx',minBet:'100000',maxBet:'25000000',maxPool:'500000000'};
const incentives=(options:[string,string],extra:Partial<PlotIncentives>={}):PlotIncentives=>({canAdd:true,backedOutcomeId:'yes',
 options:[{outcomeId:'yes',amount:options[0],backers:9},{outcomeId:'no',amount:options[1],backers:null}],...extra});
const market:PlotReadMarket={id:'m',broadcasterId:'b',broadcasterLogin:'ramitapai',broadcasterName:'ramitapai',predictionId:'p',marketIdentity:'ab'.repeat(32),title:'Wins the next game?',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2048'},{id:'no',label:'No',optionIndex:1,stake:'1152'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerFee:null,treasuryFee:null,treasuryBps:200,streamerBps:200,closesAt:'2099-01-01T00:00:00Z',timeoutAt:'2099-01-02T00:00:00Z',venue,asset:usdcAsset,incentives:incentives(['135000000','0'])};
const incentive:MarketIncentive={outcomeId:'yes',amount:'135000000',goal:'200000000',backers:9};
const card=(props:Record<string,unknown>={},over:Partial<PlotReadMarket>={})=>renderToStaticMarkup(createElement(PlotMarketCard,{market:{...market,...over},asset:usdcAsset,onChoose:()=>{},...props}));
const text=(html:string)=>html.replace(/<[^>]+>/g,'').replace(/&#x27;/g,"'");
const addButtons=(html:string)=>html.match(/aria-label="Add USDC bounty to [^"]+"/g)??[];

test('the market card shows nothing about a bounty unless the server sends one',()=>{
 assert.doesNotMatch(card({},{incentives:undefined}),/phone-boost-chip|bounty/i);
 assert.doesNotMatch(card({},{incentives:null}),/phone-boost-chip|bounty/i);
});

test('open bounty is a chip on the option it backs, neutral, in USDC',()=>{
 const html=card(),plain=text(html);
 assert.match(plain,/\+135 USDC · 9Yes bounty: 135 USDC from 9 backers · paid out by Byte if Yes wins · refunded otherwiseYes64%/);
 const chip=html.slice(html.indexOf('phone-boost-chip'),html.indexOf('phone-outcome-name'));
 assert.doesNotMatch(text(chip),/@ramitapai|goes to|For @|optimistic/i);
 assert.match(chip,/lucide-zap/);
 // The chip sits in the slot of the backed option, after the pool.
 assert.ok(html.indexOf('phone-pool-split')<html.indexOf('phone-outcomes')&&html.indexOf('phone-outcomes')<html.indexOf('phone-boost-chip'));
 assert.match(html,/aria-describedby="[^"]+"/);
 // A venue other than Byte is named as the payer.
 assert.match(text(card({},{venue:{...venue,by:'Other'}})),/paid out by Other if Yes wins/);
});

test('zero on the backed option says Be the first only when canAdd',()=>{
 assert.match(text(card({},{incentives:incentives(['0','0'])})),/Bounty availableYes bounty available · be the first · paid out by Byte if Yes wins · refunded otherwise/);
 assert.doesNotMatch(card({},{incentives:incentives(['0','0'],{canAdd:false})}),/phone-boost-chip/);
 // A closed market without bounties has nothing available.
 assert.doesNotMatch(card({},{incentives:incentives(['0','0']),twitchStatus:'locked',chainStatus:'locked'}),/phone-boost-chip/);
 assert.deepEqual(shownIncentives({...market,incentives:incentives(['0','0'])}).map(({label,backed})=>[label,backed]),[['Yes',true]]);
 assert.deepEqual(shownIncentives({...market,incentives:incentives(['0','0'],{canAdd:false})}),[]);
});

test('no backed option: amounts above 0 without Add',()=>{
 const unbacked=incentives(['0','40000000'],{canAdd:false,backedOutcomeId:null});
 const html=card({onAddIncentive:()=>{}},{incentives:unbacked});
 assert.match(text(html),/\+40 USDCNo bounty: 40 USDC · paid out by Byte if No wins/);
 assert.doesNotMatch(text(html),/Yes bounty/);
 assert.deepEqual(addButtons(html),[]);
});

test('Add only on the backed option when canAdd, open and enabled',()=>{
 const both=incentives(['135000000','20000000']);
 let added='';
 assert.deepEqual(addButtons(card({onAddIncentive:(id:string)=>{added=id;}},{incentives:both})),['aria-label="Add USDC bounty to Yes"']);
 assert.equal(added,'');
 for(const [props,over] of [
  [{},{}],
  [{onAddIncentive:()=>{},enabled:false},{}],
  [{onAddIncentive:()=>{}},{incentives:{...both,canAdd:false}}],
  [{onAddIncentive:()=>{}},{chainStatus:'locked'}],
  [{onAddIncentive:()=>{}},{twitchStatus:'locked'}],
  [{onAddIncentive:()=>{}},{closesAt:'2000-01-01T00:00:00Z'}],
 ] as [Record<string,unknown>,Partial<PlotReadMarket>][]){
  const html=card(props,{incentives:both,...over});
  assert.match(text(html),/Yes bounty: 135 USDC/,JSON.stringify(over));
  assert.deepEqual(addButtons(html),[],JSON.stringify([props,over]));
 }
});

test('settled bounty: paid out by Byte, not paid and refunded, voided',()=>{
 const render=(props:Record<string,unknown>)=>renderToStaticMarkup(createElement(IncentiveResult,{incentive,outcomeTitle:'Yes',paidBy:'Byte',winnerId:null,canceled:false,...props}));
 const paid=render({winnerId:'yes'}),lost=render({winnerId:'no'}),voided=render({canceled:true});
 assert.match(text(paid),/Yes bounty135 USDC paid out by Byte/);assert.match(paid,/lucide-check/);
 assert.match(text(lost),/Yes bountyNot paid · Yes lost · 135 USDC refunded to backers/);assert.match(lost,/lucide-x/);
 assert.match(text(voided),/Yes bounty135 USDC refunded to backers · market voided/);
 for(const html of [paid,lost,voided])assert.match(text(html),/Backers9/);
 assert.doesNotMatch(text(render({winnerId:'yes',incentive:{...incentive,backers:null}})),/Backers/);
 assert.equal(render({winnerId:null}),'');
 assert.equal(render({winnerId:'yes',incentive:{...incentive,amount:'0'}}),'');
 assert.equal(render({canceled:true,incentive:{...incentive,amount:'0'}}),'');
});

test('market card shows IncentiveResult when settled',()=>{
 const settled=incentives(['135000000','0']);
 const resolved=card({onAddIncentive:()=>{}},{incentives:settled,chainStatus:'resolved',twitchStatus:'resolved',winnerId:'no'});
 assert.match(text(resolved),/Not paid · Yes lost · 135 USDC refunded to backers/);
 assert.doesNotMatch(text(resolved),/paid out by Byte if|No bounty/i);
 assert.doesNotMatch(resolved,/phone-boost-chip/);
 assert.deepEqual(addButtons(resolved),[]);
 assert.match(text(card({},{incentives:settled,chainStatus:'canceled',twitchStatus:'canceled'})),/135 USDC refunded to backers · market voided/);
});

test('resolution card shows the bounty apart from Your result for resolved and canceled',()=>{
 const account:PlotAccount={wallet:'w',balance:'0',readStatus:'finalized',positions:[]};
 const position=(chainStatus:'resolved'|'canceled',payout:string):PlotAccount['positions'][number]=>({marketId:'m',optionId:'no',optionIndex:1,sequence:'1',stake:'5000000',payout,claimed:true,chainStatus});
 const render=(over:Partial<PlotReadMarket>,p:PlotAccount['positions'][number])=>renderToStaticMarkup(createElement(PlotResolutionCard,{market:{...market,...over},asset:usdcAsset,account,position:p,paidBy:'Byte'}));
 const resolved=render({chainStatus:'resolved',twitchStatus:'resolved',winnerId:'no'},position('resolved','9000000'));
 const bounty=resolved.indexOf('aria-label="Bounty result"'),personal=resolved.indexOf('aria-label="Your result"');
 assert.ok(bounty>0&&bounty<personal);
 const block=text(resolved.slice(bounty,personal));
 assert.match(block,/Not paid · Yes lost · 135 USDC refunded to backers/);
 // The bounty never enters the personal numbers.
 assert.match(text(resolved.slice(personal)),/Your bet5 USDC.*Total payout \(includes stake\)9 USDC.*Net\+4 USDC/);
 const canceled=render({chainStatus:'canceled',twitchStatus:'canceled'},position('canceled','5000000'));
 assert.match(text(canceled.slice(canceled.indexOf('aria-label="Bounty result"'),canceled.indexOf('aria-label="Your result"'))),/135 USDC refunded to backers · market voided/);
 assert.doesNotMatch(render({chainStatus:'resolved',twitchStatus:'resolved',winnerId:'no',incentives:incentives(['0','0'])},position('resolved','9000000')),/Bounty result/);
 assert.doesNotMatch(render({chainStatus:'open',twitchStatus:'open'},position('resolved','9000000')),/Bounty result/);
});

const quote=(over:Partial<IncentiveQuote>={}):IncentiveQuote=>({outcomeId:'yes',open:true,minUnits:'6000000',maxUnits:'20000000',deadline:'2099-01-01T00:00:00Z',...over});
const sheet=(props:Record<string,unknown>)=>renderToStaticMarkup(createElement(IncentiveSheet,{title:'Wins the next game?',outcomeTitle:'Yes',paidBy:'Byte',incentive,asset:usdcAsset,balance:50_000_000n,quote:quote(),quoteError:null,busy:false,onClose:()=>{},onAdd:()=>{},...props}));
const quick=(html:string)=>[...(html.match(/aria-label="Quick amounts">(.*?)<\/div>/)?.[1]??'').matchAll(/>([^<]+)<\/button>/g)].map(m=>m[1]);

test('sheet filters quick amounts to the window',()=>{
 const html=sheet({}),plain=text(html);
 assert.match(plain,/Add bounty/);
 assert.match(plain,/Wins the next game\? · Yes/);
 assert.match(plain,/Min 6 USDC · Max 20 USDC/);
 assert.deepEqual(quick(html),['10','Max']);
 assert.deepEqual(quick(sheet({quote:quote({minUnits:'1000000',maxUnits:'100000000'})})),['5','10','25','Max']);
 assert.match(plain,/If Yes winsByte pays out 135 USDC/);
 assert.match(plain,/OtherwiseRefunded to your wallet/);
 assert.match(plain,/Not a bet: you don’t win anything\./);
 assert.match(html,/<button[^>]*type="submit"[^>]*disabled=""/);
});

test('sheet waits for the window and stops when Byte is closed or down',()=>{
 const loading=sheet({quote:null});
 assert.match(text(loading),/Loading bounty limits…/);
 assert.match(loading,/<button[^>]*type="submit"[^>]*disabled=""/);
 const closed=sheet({quote:quote({open:false})});
 assert.match(closed,/role="alert">Bounties are closed for this market\.</);
 assert.match(closed,/<button[^>]*type="submit"[^>]*disabled=""/);
 const down=sheet({quote:null,quoteError:'Byte is unavailable. Nothing was charged.'});
 assert.match(down,/role="alert">Byte is unavailable\. Nothing was charged\.</);
 assert.match(down,/<button[^>]*type="submit"[^>]*disabled=""/);
});

test('sheet alerts below the minimum, above the maximum or the balance',()=>{
 const q=quote();
 assert.equal(incentiveAlert(5_999_999n,q,50_000_000n,usdcAsset),'Minimum bounty is 6 USDC.');
 assert.equal(incentiveAlert(20_000_001n,q,50_000_000n,usdcAsset),'Maximum bounty is 20 USDC.');
 assert.equal(incentiveAlert(10_000_000n,q,9_000_000n,usdcAsset),'You don’t have enough USDC.');
 assert.equal(incentiveAlert(10_000_000n,q,null,usdcAsset),null);
 assert.equal(incentiveAlert(6_000_000n,q,6_000_000n,usdcAsset),null);
 assert.equal(incentiveAlert(20_000_000n,q,50_000_000n,usdcAsset),null);
 assert.equal(incentiveAlert(0n,q,50_000_000n,usdcAsset),null);
});

test('bet sheet offers an optional bounty only when given one, off by default',()=>{
 const sheet=(bounty?:{quote:IncentiveQuote|null;quoteError:string|null;paidBy:string})=>renderToStaticMarkup(createElement(BetSheet,{market,optionId:'yes',asset:usdcAsset,balance:50_000_000n,stake:0n,busy:false,blocked:false,onClose:()=>{},onConfirm:()=>{},...bounty?{bounty}:{}}));
 const quote:IncentiveQuote={outcomeId:'yes',open:true,minUnits:'1000000',maxUnits:'100000000',deadline:'2099-01-01T00:00:00Z'};
 const html=sheet({quote,quoteError:null,paidBy:'Byte'});
 assert.match(text(html),/Also add a bounty to YesOptional · paid out by Byte if Yes wins · refunded otherwise/);
 assert.match(html,/role="switch"/);
 assert.doesNotMatch(html,/checked=""/);
 assert.match(text(html),/Confirm bet/);
 assert.doesNotMatch(text(html),/Confirm bet \+ bounty/);
 assert.doesNotMatch(sheet(),/phone-bet-bounty/);
});
