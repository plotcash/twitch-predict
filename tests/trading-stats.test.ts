import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {alignToFiveMinutes,FIVE_MINUTES_MS,isAlignedWindow,moveStats,pickReferencePool,pointAt} from '../src/trading/stats.js';
import {poolListSchema} from '../src/coingecko/schemas.js';
import type {PoolStats,PricePoint} from '../src/trading/types.js';

const fixture=(name:string)=>JSON.parse(readFileSync(new URL(`./fixtures/coingecko/${name}.json`,import.meta.url),'utf8'));
const SOL_ADDRESS='So11111111111111111111111111111111111111112';
const ORCA_SOL_USDC='Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const spamSearch=poolListSchema().parse(fixture('onchain-search-pools-sol-spam'));
const tokenPools=poolListSchema(SOL_ADDRESS).parse(fixture('onchain-token-pools'));
const COINGECKO_SOL_PRICE=59.55;

function pool(overrides:Partial<PoolStats>&{traders?:number;trades?:number;volume?:number}={}):PoolStats{
 const {traders=100,trades=300,volume=100_000,...rest}=overrides;
 const bucket={buys:trades/2,sells:trades/2,buyers:traders/2,sellers:traders/2,uniqueTraders:traders};
 return {address:'p'.repeat(40),name:'SOL / USDC',dex:'orca',baseToken:SOL_ADDRESS,quoteToken:'usdc',priceUsd:COINGECKO_SOL_PRICE,createdAt:null,reserveInUsd:1_000_000,volumeUsd:{m5:0,h1:volume,h24:volume},transactions:{m5:bucket,h1:bucket,h24:bucket},...rest};
}

test('the recorded SOL search holds spam pools with the largest reserve',()=>{
 const biggest=[...spamSearch].sort((a,b)=>b.reserveInUsd-a.reserveInUsd)[0];
 assert.ok(biggest.reserveInUsd>1_000_000_000);
 assert.ok(biggest.transactions.h1.uniqueTraders<=3);
 assert.notEqual(biggest.address,ORCA_SOL_USDC);
});

test('pickReferencePool ignores reserve and picks the real SOL/USDC pool from the recorded spam',()=>{
 const result=pickReferencePool(spamSearch,COINGECKO_SOL_PRICE);
 assert.ok(result.ok);
 assert.equal(result.pool.address,ORCA_SOL_USDC);
 const reasons=new Map(result.rejected.map(r=>[r.address.slice(0,8),r.reason]));
 assert.equal(reasons.get('35aFe6Fh'),'price_deviation');
 assert.equal(reasons.get('Eocz7H8F'),'price_deviation');
 assert.equal(reasons.get('98iRASsT'),'price_deviation');
});

test('pickReferencePool rejects the recorded spam pools of the SOL token',()=>{
 const result=pickReferencePool(tokenPools,COINGECKO_SOL_PRICE);
 assert.ok(result.ok);
 assert.equal(result.pool.address,ORCA_SOL_USDC);
 assert.ok(tokenPools.filter(p=>p.name==='MONERO / SOL').every(p=>result.rejected.some(r=>r.address===p.address)));
});

test('pickReferencePool drops pools by deviation, trades, traders and volume',()=>{
 const good=pool({address:'good'});
 const cases:[string,PoolStats,string][]=[
  ['deviation',pool({address:'a',priceUsd:COINGECKO_SOL_PRICE*1.011}),'price_deviation'],
  ['no price',pool({address:'b',priceUsd:null}),'no_price'],
  ['few trades',pool({address:'c',trades:5}),'few_trades'],
  ['few traders',pool({address:'d',traders:3}),'few_traders'],
  ['low volume',pool({address:'e',volume:50}),'low_volume'],
 ];
 for(const [label,bad,reason] of cases){
  const result=pickReferencePool([bad,good],COINGECKO_SOL_PRICE);
  assert.ok(result.ok,label);
  assert.equal(result.pool.address,'good',label);
  assert.deepEqual(result.rejected,[{address:bad.address,reason}],label);
 }
 assert.ok(pickReferencePool([pool({priceUsd:COINGECKO_SOL_PRICE*1.0099})],COINGECKO_SOL_PRICE).ok);
});

test('pickReferencePool never ranks by reserve_in_usd',()=>{
 const fake=pool({address:'fake',reserveInUsd:2_000_000_000,traders:20,volume:20_000});
 const real=pool({address:'real',reserveInUsd:1_000,traders:400,volume:900_000});
 const result=pickReferencePool([fake,real],COINGECKO_SOL_PRICE);
 assert.ok(result.ok);
 assert.equal(result.pool.address,'real');
});

test('pickReferencePool fails closed when no pool passes or the price is unusable',()=>{
 const none=pickReferencePool([pool({traders:1})],COINGECKO_SOL_PRICE);
 assert.deepEqual(none,{ok:false,reason:'no_reference_pool',rejected:[{address:'p'.repeat(40),reason:'few_traders'}]});
 assert.equal(pickReferencePool([],COINGECKO_SOL_PRICE).ok,false);
 for(const price of [0,-1,Number.NaN])assert.equal(pickReferencePool([pool()],price).ok,false);
});

const point=(minute:number,price:number):PricePoint=>({at:minute*60_000,price,source:'coingecko_market_chart'});

test('pointAt returns only the exact timestamp',()=>{
 const series=[point(0,10),point(5,11),point(10,12)];
 assert.deepEqual(pointAt(series,5*60_000),series[1]);
 assert.equal(pointAt(series,5*60_000+1),'missing');
 assert.equal(pointAt(series,15*60_000),'missing');
 assert.equal(pointAt([],0),'missing');
});

test('moveStats summarises exact-offset changes',()=>{
 const series=[point(0,100),point(5,101),point(10,100.5),point(15,102),point(20,99)];
 const stats=moveStats(series,5,[1,2]);
 assert.equal(stats.samples,4);
 assert.equal(stats.upFrequency,0.5);
 const abs=[1,Math.abs(-0.5/101*100),1.5/100.5*100,3/102*100].sort((a,b)=>a-b);
 assert.ok(Math.abs(stats.medianAbsMovePct!-(abs[1]+abs[2])/2)<1e-9);
 assert.deepEqual(stats.atLeast.map(a=>a.thresholdPct),[1,2]);
 assert.equal(stats.atLeast[0].frequency,0.75);
 assert.equal(stats.atLeast[1].frequency,0.25);
});

test('moveStats skips missing end points and reports no data as null',()=>{
 const gap=[point(0,100),point(5,101),point(20,105)];
 assert.equal(moveStats(gap,5).samples,1);
 assert.equal(moveStats(gap,15).samples,1);
 assert.equal(moveStats(gap,10).samples,0);
 const empty=moveStats([],5,[1]);
 assert.deepEqual(empty,{samples:0,medianAbsMovePct:null,upFrequency:null,atLeast:[{thresholdPct:1,frequency:null}]});
 assert.equal(moveStats(gap,0).samples,0);
 assert.equal(moveStats(gap,7).samples,0);
});

test('windows are aligned to 5 minutes UTC',()=>{
 const base=Date.UTC(2026,11,9,6,0,0);
 assert.equal(alignToFiveMinutes(base+4*60_000+59_000),base);
 assert.equal(alignToFiveMinutes(base+1,'ceil'),base+FIVE_MINUTES_MS);
 assert.equal(alignToFiveMinutes(base,'ceil'),base);
 assert.ok(isAlignedWindow({start:base,end:base+FIVE_MINUTES_MS}));
 assert.equal(isAlignedWindow({start:base+1,end:base+FIVE_MINUTES_MS}),false);
 assert.equal(isAlignedWindow({start:base,end:base}),false);
});
