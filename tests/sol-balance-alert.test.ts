import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import {checkSolBalances,estimateSolBurn,isSolBalanceLow,solBalanceAlertThreshold,solDaysLeft,DEFAULT_SOL_BALANCE_ALERT_LAMPORTS} from '../src/cloud/plot/sol-balance-alert.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';
import {withServer} from './fixtures/http.js';

const config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};
const SOL=1_000_000_000n,HOUR=3_600_000;

test('SOL alert threshold defaults to 1 SOL and rejects invalid values',()=>{
 assert.equal(solBalanceAlertThreshold({}),DEFAULT_SOL_BALANCE_ALERT_LAMPORTS);
 assert.equal(solBalanceAlertThreshold({PLOT_SOL_BALANCE_ALERT_LAMPORTS:''}),DEFAULT_SOL_BALANCE_ALERT_LAMPORTS);
 assert.equal(solBalanceAlertThreshold({PLOT_SOL_BALANCE_ALERT_LAMPORTS:'250000000'}),250_000_000n);
 assert.equal(solBalanceAlertThreshold({PLOT_SOL_BALANCE_ALERT_LAMPORTS:'0'}),0n);
 for(const bad of ['-1','1.5','1e9',' 5','abc','99999999999999999999999'])assert.throws(()=>solBalanceAlertThreshold({PLOT_SOL_BALANCE_ALERT_LAMPORTS:bad}),/Invalid PLOT_SOL_BALANCE_ALERT_LAMPORTS/);
});

test('a wallet alerts only when strictly below the threshold',()=>{
 assert.equal(isSolBalanceLow(SOL-1n,SOL),true);
 assert.equal(isSolBalanceLow(SOL,SOL),false);
 assert.equal(isSolBalanceLow(SOL+1n,SOL),false);
});

test('days left comes from the net burn since the oldest sample inside the 24 h window',()=>{
 const now=Date.UTC(2026,11,15,12,0);
 const history=[
  {lamports:8n*SOL,observedAt:now-48*HOUR},
  {lamports:3n*SOL,observedAt:now-24*HOUR},
  {lamports:2n*SOL,observedAt:now-12*HOUR},
 ];
 assert.deepEqual(estimateSolBurn({lamports:SOL,observedAt:now},history),{burnLamportsPerDay:2n*SOL,daysLeft:0.5});
 assert.deepEqual(estimateSolBurn({lamports:SOL,observedAt:now},[{lamports:2n*SOL,observedAt:now-6*HOUR}]),{burnLamportsPerDay:4n*SOL,daysLeft:0.25});
});

test('without net burn or without history the days left estimate is unknown',()=>{
 const now=Date.UTC(2026,11,15,12,0);
 assert.deepEqual(estimateSolBurn({lamports:SOL,observedAt:now},[]),{burnLamportsPerDay:null,daysLeft:null});
 assert.deepEqual(estimateSolBurn({lamports:SOL,observedAt:now},[{lamports:2n*SOL,observedAt:now-25*HOUR}]),{burnLamportsPerDay:null,daysLeft:null});
 assert.deepEqual(estimateSolBurn({lamports:2n*SOL,observedAt:now},[{lamports:SOL,observedAt:now-HOUR}]),{burnLamportsPerDay:0n,daysLeft:null});
 assert.equal(solDaysLeft(SOL,0n),null);
 assert.equal(solDaysLeft(SOL,null),null);
 assert.equal(solDaysLeft(3n*SOL,2n*SOL),1.5);
});

test('checkSolBalances stores readings, logs only low wallets and health exposes them without addresses',sqlOptions,()=>withDatabase(async database=>{
 const now=Date.UTC(2026,11,15,12,0),threshold=SOL,logs:string[]=[];
 const first=await checkSolBalances(database,[
  {role:'resolver',lamports:5n*SOL},
  {role:'payment',lamports:600_000_000n},
  {role:'sponsor',lamports:2n*SOL},
 ],{thresholdLamports:threshold,now:now-24*HOUR,log:line=>logs.push(line)});
 assert.deepEqual(first.map(({role,low,daysLeft})=>({role,low,daysLeft})),[
  {role:'resolver',low:false,daysLeft:null},
  {role:'payment',low:true,daysLeft:null},
  {role:'sponsor',low:false,daysLeft:null},
 ]);
 assert.equal(logs.length,1);
 assert.deepEqual(JSON.parse(logs[0]),{event:'sol_balance_low',wallet:'payment',lamports:'600000000',thresholdLamports:'1000000000',daysLeft:null,checkedAt:new Date(now-24*HOUR).toISOString()});

 const second=await checkSolBalances(database,[
  {role:'resolver',lamports:2n*SOL},
  {role:'payment',lamports:200_000_000n},
  {role:'sponsor',lamports:4n*SOL},
 ],{thresholdLamports:threshold,now,log:line=>logs.push(line)});
 assert.deepEqual(second.map(({role,low,burnLamportsPerDay,daysLeft})=>({role,low,burnLamportsPerDay,daysLeft})),[
  {role:'resolver',low:false,burnLamportsPerDay:3n*SOL,daysLeft:0.67},
  {role:'payment',low:true,burnLamportsPerDay:400_000_000n,daysLeft:0.5},
  {role:'sponsor',low:false,burnLamportsPerDay:0n,daysLeft:null},
 ]);
 assert.equal(logs.length,2,'only the wallet below the threshold logs again');
 assert.equal(JSON.parse(logs[1]).wallet,'payment');

 await withServer(cloudApp(database,config,fixtureProvider()),async base=>{
  const response=await fetch(base+'/api/health'),body=await response.json() as {solBalanceAlert:boolean;solBalances:Record<string,Record<string,unknown>>};
  assert.equal(response.status,200);
  assert.equal(body.solBalanceAlert,true);
  assert.deepEqual(Object.keys(body.solBalances).sort(),['payment','resolver','sponsor']);
  assert.deepEqual(body.solBalances.resolver,{lamports:'2000000000',thresholdLamports:'1000000000',burnLamportsPerDay:'3000000000',low:false,daysLeft:0.67,checkedAt:new Date(now).toISOString()});
  assert.deepEqual(body.solBalances.payment,{lamports:'200000000',thresholdLamports:'1000000000',burnLamportsPerDay:'400000000',low:true,daysLeft:0.5,checkedAt:new Date(now).toISOString()});
  assert.deepEqual(body.solBalances.sponsor,{lamports:'4000000000',thresholdLamports:'1000000000',burnLamportsPerDay:'0',low:false,daysLeft:null,checkedAt:new Date(now).toISOString()});
  assert.doesNotMatch(JSON.stringify(body.solBalances),/address|wallet/i);
 });
}));
