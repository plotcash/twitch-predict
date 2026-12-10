import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {PlotAccount} from '../src/plot/plot-account-client.js';
import {parsePlotMarkets,type PlotReadMarket,type PlotTrading} from '../src/plot/plot-read-client.js';
import {PlotMarketCard} from '../src/ui/components/plot-market-card.js';
import {PlotResolutionCard} from '../src/ui/components/plot-resolution-card.js';
import {TradingBadge} from '../src/ui/components/trading-badge.js';
import {TradingEvidence,TradingMarketInfo,tradingSourceLabel} from '../src/ui/components/trading-evidence.js';
import type {TradingContext} from '../src/cloud/trading-context.js';

const start=Date.parse('2026-12-13T15:20:00Z'),end=Date.parse('2026-12-13T15:35:00Z');
const direction:PlotTrading={asset:{kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'},template:'direction',rule:'close_above_open',windowStart:new Date(start).toISOString(),windowEnd:new Date(end).toISOString(),thresholdPct:null,source:'coingecko_market_chart',evidence:null};
const decided=(over:Partial<NonNullable<PlotTrading['evidence']>>={}):PlotTrading=>({...direction,evidence:{template:'direction',rule:'close_above_open',window:{start,end},source:'coingecko_market_chart',asset:direction.asset,request:{endpoint:'/coins/solana/market_chart/range',params:{}},
 points:[{at:start,price:59.55,source:'coingecko_market_chart'},{at:end,price:59.42,source:'coingecko_market_chart'}],decidedAt:new Date(end+360_000).toISOString(),changePct:-0.218304,side:'no',...over}});
const pool:PlotTrading={...direction,asset:{kind:'solana_token',mint:'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',pool:'58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2',symbol:'BONK',name:'Bonk'},template:'move',rule:'abs_change_at_least_threshold',thresholdPct:0.21,source:'onchain_pool_ohlcv'};
const market:PlotReadMarket={id:'b:plot-1',broadcasterId:'b',broadcasterLogin:null,broadcasterName:'Trader',predictionId:'plot-1',marketIdentity:'ab'.repeat(32),title:'Will SOL close above its 15:20 UTC price at 15:35 UTC?',
 options:[{id:'0',label:'Yes, higher',optionIndex:0,stake:'300'},{id:'1',label:'No, same or lower',optionIndex:1,stake:'200'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2026-12-13T15:18:00Z',timeoutAt:'2026-12-14T15:18:00Z',trading:direction};
const text=(html:string)=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/\s+/g,' ').trim();
// The card loads the trading details on demand: the first render starts loading them, the second shows them.
const loaded=async(element:Parameters<typeof renderToStaticMarkup>[0])=>{renderToStaticMarkup(element);await import('../src/ui/components/trading-evidence.js');await new Promise(resolve=>setImmediate(resolve));return renderToStaticMarkup(element);};
const account=(payout:string|null):PlotAccount=>({wallet:'w',balance:'0',readStatus:'finalized',positions:[{marketId:market.id,optionId:'1',stake:'100',payout,claimed:true,chainStatus:'resolved'}]} as unknown as PlotAccount);

test('the badge names the asset and the kind of question in text, not only color',()=>{
 const html=renderToStaticMarkup(createElement(TradingBadge,{symbol:'SOL',template:'move'}));
 assert.match(html,/aria-label="SOL price market · Big move"/);
 assert.match(text(html),/^SOL$/);
});

test('an open market says what it predicts, the window in UTC and local time, the threshold and that the reference price comes later',()=>{
 const plain=text(renderToStaticMarkup(createElement(TradingMarketInfo,{trading:direction,now:start-300_000})));
 assert.match(plain,/Yes wins if SOL is higher at 15:35 UTC than at 15:20 UTC\./);
 assert.match(plain,/The reference price is taken at 15:20 UTC\./);
 assert.match(plain,/Window 15:20–15:35 UTC \d\d:\d\d–\d\d:\d\d your time/);
 assert.match(plain,/Threshold Above the 15:20 UTC price \(USD\)\. A tie is No\./);
 assert.match(plain,/Source CoinGecko/);
 assert.match(plain,/Price data provided by CoinGecko/);
 assert.doesNotMatch(plain,/Reference price/);
});

test('once the window started, the reference price shows as soon as the server has it',()=>{
 const waiting=text(renderToStaticMarkup(createElement(TradingMarketInfo,{trading:direction,now:start+60_000})));
 assert.match(waiting,/Reference price 15:20 UTC price Shown once the source publishes it/);
 assert.doesNotMatch(waiting,/is taken at/);
 const known=text(renderToStaticMarkup(createElement(TradingMarketInfo,{trading:{...direction,reference:{at:start,price:59.55,source:'coingecko_market_chart'}},now:start+60_000})));
 assert.match(known,/Reference price \$59\.55 USD at 15:20 UTC/);
});

test('a move market writes its threshold with units and the start price wording',()=>{
 const plain=text(renderToStaticMarkup(createElement(TradingMarketInfo,{trading:pool,now:start-1})));
 assert.match(plain,/Yes wins if BONK moves 0\.21% or more, up or down, between 15:20 UTC and 15:35 UTC\./);
 assert.match(plain,/The start price is taken at 15:20 UTC\./);
 assert.match(plain,/Threshold ±0\.21% from the 15:20 UTC price \(USD\)/);
 assert.match(plain,/GeckoTerminal, pool 58oQ…YQo2/);
 assert.match(plain,/On-chain data provided by GeckoTerminal/);
});

test('the pool is named from the channel context when it is the same pool',()=>{
 const context={onchain:{pool:'58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2',poolName:'SOL / USDC',dex:'orca'}} as unknown as TradingContext;
 assert.equal(tradingSourceLabel(pool,context),'GeckoTerminal, pool Orca SOL / USDC');
 assert.equal(tradingSourceLabel(pool,{onchain:{pool:'other',poolName:'X',dex:null}} as unknown as TradingContext),'GeckoTerminal, pool 58oQ…YQo2');
 assert.equal(tradingSourceLabel(direction,context),'CoinGecko');
});

test('the evidence shows both prices with UTC time and source, the change in words and the series link',()=>{
 const html=renderToStaticMarkup(createElement(TradingEvidence,{trading:decided(),canceled:false})),plain=text(html);
 assert.match(plain,/Start price 15:20 UTC \$59\.55 USD CoinGecko/);
 assert.match(plain,/End price 15:35 UTC \$59\.42 USD CoinGecko/);
 assert.match(plain,/Change Down 0\.22%/);
 assert.match(html,/href="https:\/\/www\.coingecko\.com\/en\/coins\/solana"/);
 assert.match(plain,/See the price chart on CoinGecko \(opens in a new tab\)/);
 const gt=renderToStaticMarkup(createElement(TradingEvidence,{trading:{...pool,evidence:{...decided().evidence!,changePct:0.3,points:[]}},canceled:false}));
 assert.match(gt,/href="https:\/\/www\.geckoterminal\.com\/solana\/pools\/58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2"/);
 assert.match(text(gt),/Start price 15:20 UTC Not published .*Change Up 0\.30% Needed ±0\.21%/);
});

test('a canceled market says why and that every bet was refunded',()=>{
 const plain=text(renderToStaticMarkup(createElement(TradingEvidence,{trading:decided({points:[{at:start,price:59.55,source:'coingecko_market_chart'}],changePct:undefined,side:undefined,cancelReason:'missing_point'}),canceled:true})));
 assert.match(plain,/Canceled because the source never published one of the two prices\. Every bet was refunded\./);
 assert.match(plain,/End price 15:35 UTC Not published/);
 assert.doesNotMatch(plain,/Change/);
});

test('the feed card carries the badge and the rule while open, the evidence once resolved',async()=>{
 const open=await loaded(createElement(PlotMarketCard,{market,onChoose:()=>{}}));
 assert.match(open,/trading-badge/);assert.match(open,/trading-info/);assert.doesNotMatch(open,/trading-evidence/);
 const resolved=text(await loaded(createElement(PlotMarketCard,{market:{...market,twitchStatus:'resolved',chainStatus:'resolved',winnerId:'1',trading:decided()},onChoose:()=>{}})));
 assert.match(resolved,/Market result: winner No, same or lower · lost Yes, higher/);
 assert.match(resolved,/Start price 15:20 UTC \$59\.55 USD CoinGecko/);
 const lol=renderToStaticMarkup(createElement(PlotMarketCard,{market:{...market,trading:undefined},onChoose:()=>{}}));
 assert.doesNotMatch(lol,/trading-/);
});

test('the resolution card keeps the market result apart from the personal result, with bet, total payout and net in PLOT',async()=>{
 const resolved={...market,twitchStatus:'resolved' as const,chainStatus:'resolved' as const,winnerId:'1',trading:decided()};
 const plain=text(await loaded(createElement(PlotResolutionCard,{market:resolved,account:account('166'),position:{marketId:market.id,optionId:'1',stake:'100',payout:'166',claimed:true,chainStatus:'resolved'} as never})));
 assert.match(plain,/No, same or lower Won/);assert.match(plain,/Yes, higher Lost/);
 assert.match(plain,/Start price 15:20 UTC \$59\.55 USD CoinGecko End price 15:35 UTC \$59\.42 USD CoinGecko/);
 assert.match(plain,/Your net profit \+66 PLOT/);
 assert.match(plain,/Your bet 100 PLOT Total payout \(includes stake\) 166 PLOT Net \+66 PLOT/);
 const canceled=text(await loaded(createElement(PlotResolutionCard,{market:{...resolved,twitchStatus:'canceled',chainStatus:'canceled',winnerId:null,trading:decided({cancelReason:'data_unavailable'})},account:account('100'),position:{marketId:market.id,optionId:'1',stake:'100',payout:'100',claimed:true,chainStatus:'canceled'} as never})));
 assert.match(canceled,/Canceled because the price source kept failing for 2 hours\. Every bet was refunded\./);
 assert.match(canceled,/Total payout \(refund\) 100 PLOT Net 0 PLOT/);
});

test('the read client keeps a valid trading market and drops only what it cannot trust',()=>{
 const raw={...market,trading:{...decided(),thresholdPct:null}};
 const [parsed]=parsePlotMarkets({markets:[raw]});
 assert.equal(parsed.trading?.asset.symbol,'SOL');assert.equal(parsed.trading?.evidence?.points.length,2);assert.equal(parsed.trading?.reference,null);
 assert.equal(parsePlotMarkets({markets:[{...raw,trading:{...raw.trading,source:'elsewhere'}}]})[0].trading,null);
 assert.equal(parsePlotMarkets({markets:[{...raw,trading:{...raw.trading,asset:{kind:'coin',coingeckoId:'../x',symbol:'SOL',name:'S'}}}]})[0].trading,null);
 assert.equal(parsePlotMarkets({markets:[{...raw,trading:{...raw.trading,evidence:{points:[{at:1,price:-1}]}}}]})[0].trading?.evidence,null);
 assert.equal(parsePlotMarkets({markets:[{...market,trading:undefined}]})[0].trading,undefined);
});
