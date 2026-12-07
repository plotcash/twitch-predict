import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import {MarketProviders} from '../src/markets/registry.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';
const env={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};
const usdc={id:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',symbol:'USDC',decimals:6};
const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot-mint',symbol:'PLOT',decimals:0},execution:'solana' as const};

test('the public config stays PLOT and names the current provider that sets the balance and purchase',sqlOptions,()=>withDatabase(async db=>{
 const plot=fixtureProvider({config:plotConfig}),byte=fixtureProvider({config:{id:'byte-usdc-devnet',network:'devnet',asset:usdc,execution:'solana'}});
 await withServer(cloudApp(db,env,new MarketProviders(byte,[plot])),async base=>{
  const body=await (await fetch(base+'/api/plot/v1/config')).json();
  assert.equal(body.id,'solana-devnet');
  assert.deepEqual(body.current,{id:'byte-usdc-devnet',asset:usdc});
 });
 await withServer(cloudApp(db,env,new MarketProviders(plot)),async base=>{
  const body=await (await fetch(base+'/api/plot/v1/config')).json();
  assert.deepEqual(body.current,{id:'solana-devnet',asset:plotConfig.asset});
 });
}));

test('a viewer buys exactly the chosen whole USDC by card; bad amounts, extra fields and anonymous calls are refused',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const calls:{wallet:string;email:string;units:bigint}[]=[];
 const plot=fixtureProvider({config:plotConfig,buyUsdc:async(wallet,email,units)=>{calls.push({wallet,email,units});return {orderId:'order-1',clientSecret:'s',amountUsd:'10.45',amountUsdc:'10'};}});
 const login=await accounts.walletLogin('usdc-buyer-wallet');
 await withServer(cloudApp(db,env,plot),async base=>{
  const post=(body:unknown,token:string|null=login.token)=>fetch(base+'/api/onramp/usdc',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
  const ok=await post({units:'10000000',receiptEmail:'buyer@example.com'});
  assert.equal(ok.status,200);assert.equal((await ok.json()).orderId,'order-1');
  assert.deepEqual(calls,[{wallet:'usdc-buyer-wallet',email:'buyer@example.com',units:10_000_000n}]);
  for(const units of ['0','500000','1500000','501000000','10000000.5','-1000000'])assert.equal((await post({units,receiptEmail:'buyer@example.com'})).status,400,units);
  assert.equal((await post({units:'10000000',receiptEmail:'buyer@example.com',wallet:'other'})).status,400);
  assert.equal((await post({units:'10000000',receiptEmail:'buyer@example.com'},null)).status,401);
  assert.equal(calls.length,1);
 });
}));
