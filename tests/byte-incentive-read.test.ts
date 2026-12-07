import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {Keypair,type Connection} from '@solana/web3.js';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {createByteUsdcProvider,type ByteRuntime} from '../src/markets/byte-provider.js';
import {DEVNET_GENESIS} from '../src/markets/byte/program.js';
import type {IncentiveCapability,MarketProvider} from '../src/markets/provider.js';
import {readMarkets} from '../src/markets/read.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

function runtime(database:Database,connection:unknown):ByteRuntime{
  return {connection:connection as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}}};
}
const capability:IncentiveCapability={quote:async()=>{throw new Error('unused');},invoke:async()=>{throw new Error('unused');},registerPending:async()=>{}};

async function harness(database:Database,env:NodeJS.ProcessEnv={}){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(),clock={now:Date.now()};
  const provider=createByteUsdcProvider({database,key:fixture.key,runtime:runtime(database,fixture.connection),env,fetch:fixture.fetch,now:()=>clock.now});
  const later=()=>{clock.now+=4_000;}; // past the 3 s market cache
  /** A Byte market in Plot, created on Byte through the provider lifecycle, with its backable option. */
  const market=async(prediction:string,backed:string|null='o1')=>{
    const close=new Date(clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,backed_outcome)
      VALUES($1,'b1',$2,'StreamerWa11et11111111111111111111111111','["o1","o2"]',$3,$4,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet',$5)`,
    [database.namespace,prediction,close,new Date(close.getTime()+3_600_000),backed]);
    const pm=await provider.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    const m=fixture.state.markets.find(entry=>entry.id===pm)!;
    m.closeMs=close.getTime();
    return m;
  };
  // The feed shows the view the worker stored: one refresher cycle, then the read.
  const listed=async(prediction:string,registered:MarketProvider=provider)=>{
    const providers=new MarketProviders(registered);
    await marketViewRefresher(database,providers)();
    return (await readMarkets(database,providers)).find(row=>row.predictionId===prediction)!;
  };
  return {fixture,provider,later,market,listed};
}

test('PLOT markets read incentives null',sqlOptions,()=>withDatabase(async database=>{
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,backed_outcome)
    VALUES($1,'b1','plot-1','streamer','["0","1"]',now()+interval '1 hour',now()+interval '2 hours','solana-devnet','0')`,[database.namespace]);
  const plot=fixtureProvider({config:{id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:9},execution:'solana'},
    marketView:async()=>({chainStatus:'open',options:[{id:'0',optionIndex:0,stake:'0'},{id:'1',optionIndex:1,stake:'0'}],streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null})});
  const providers=new MarketProviders(plot);
  await marketViewRefresher(database,providers)();
  const [market]=await readMarkets(database,providers);
  assert.equal(market.chainStatus,'open');
  assert.equal(market.incentives,null);
}));

test('incentive routes on PLOT answer 404 incentives_unavailable',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,backed_outcome)
    VALUES($1,'b1','plot-1','streamer','["0","1"]',now()+interval '1 hour',now()+interval '2 hours','solana-devnet','0')`,[database.namespace]);
  const h=await harness(database);
  await h.market('byte-off','o1');
  const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'}});
  const server=cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:'postgres://unused@localhost/test'},new MarketProviders(plot,[h.provider])).listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const root=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1`,{token}=await accounts.walletLogin(Keypair.generate().publicKey.toBase58());
    const call=async(method:string,path:string)=>{
      const response=await fetch(root+path,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':randomUUID()},body:method==='POST'?'{}':undefined});
      return {status:response.status,body:await response.json() as Record<string,unknown>};
    };
    // PLOT, and Byte without PLOT_BYTE_INCENTIVES: no bounties.
    for(const [method,path] of [['GET','/markets/b1/plot-1/incentive-quote?option=0'],['POST','/providers/solana-devnet/incentive-intents'],
      ['GET',`/providers/solana-devnet/incentive-intents/${randomUUID()}`],['GET','/markets/b1/byte-off/incentive-quote?option=o1'],['POST','/providers/byte-usdc-devnet/incentive-intents']]){
      const response=await call(method,path);
      assert.equal(response.status,404,`${method} ${path}`);
      assert.deepEqual(response.body,{error:'Bounties are not available for this market.',code:'incentives_unavailable'});
    }
  }finally{await new Promise(resolve=>server.close(resolve));}
}));

test('partner market maps incentiveTotals to outcomes in base units with backers',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('mapped');
  m.incentiveTotals=[1_500_000n,0n];
  m.incentives=[{option:0,amount:1_000_000},{option:0,amount:500_000},{option:1,amount:0}];
  assert.deepEqual((await h.provider.marketView('b1','mapped')).incentives,[{outcomeId:'o1',amount:'1500000',backers:2},{outcomeId:'o2',amount:'0',backers:1}]);
  // Who backed is unknown when the list cannot be read: never a made-up count, and the totals still show.
  for(const incentives of [undefined,'x',[{option:2}],[{option:'0'}],[null]]){
    m.incentives=incentives;h.later();
    assert.deepEqual((await h.provider.marketView('b1','mapped')).incentives,[{outcomeId:'o1',amount:'1500000',backers:null},{outcomeId:'o2',amount:'0',backers:null}],JSON.stringify(incentives));
  }
}));

test('read.ts exposes canAdd and backedOutcomeId',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  for(const [prediction,backed] of [['backed','o2'],['unbacked',null]] as const)(await h.market(prediction,backed)).incentiveTotals=[0n,2_000_000n];
  const enabled={...h.provider,incentives:capability};
  const options=[{outcomeId:'o1',amount:'0',backers:null},{outcomeId:'o2',amount:'2000000',backers:null}];
  assert.deepEqual((await h.listed('backed',enabled)).incentives,{canAdd:true,backedOutcomeId:'o2',options});
  assert.deepEqual((await h.listed('unbacked',enabled)).incentives,{canAdd:false,backedOutcomeId:null,options});
  assert.deepEqual((await h.listed('backed')).incentives,{canAdd:false,backedOutcomeId:'o2',options});
}));

test('canAdd is false when the venue takes no bounties for the streamer wallet (Crossmint, off curve)',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  (await h.market('swig','o1')).incentiveTotals=[0n,0n];
  const seen:{wallet:string;operatorManaged:boolean}[]=[];
  const refusing={...h.provider,incentives:{...capability,accepts:(m:{wallet:string;operatorManaged:boolean})=>{seen.push(m);return false;}}};
  assert.equal((await h.listed('swig',refusing)).incentives?.canAdd,false);
  assert.deepEqual(seen.at(-1),{wallet:'StreamerWa11et11111111111111111111111111',operatorManaged:false});
}));

test('missing, short or malformed incentiveTotals leave incentives null and the market bettable',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('broken');
  for(const totals of [undefined,[1_000_000n],[1n,2n,3n],['x',1],[-1,0],[1.5,0],'1000000',null]){
    m.incentiveTotals=totals;h.later();
    const view=await h.provider.marketView('b1','broken');
    assert.equal('incentives' in view,false,JSON.stringify(totals,(_,v)=>typeof v==='bigint'?String(v):v));
    const market=await h.listed('broken');
    assert.equal(market.incentives,null);
    assert.equal(market.chainStatus,'open');
    assert.ok(market.venue);
    assert.deepEqual(market.options.map(option=>option.stake),['0','0']);
  }
}));

test('without PLOT_BYTE_INCENTIVES the provider has no incentives and canAdd is false',sqlOptions,()=>withDatabase(async database=>{
  for(const env of [{},{PLOT_BYTE_INCENTIVES:'0'},{PLOT_BYTE_INCENTIVES:'true'}]){
    const h=await harness(database,env);
    assert.equal(h.provider.incentives,undefined);
    const prediction=`off-${Object.values(env).join('')||'unset'}`;
    (await h.market(prediction,'o1')).incentiveTotals=[0n,0n];
    assert.deepEqual((await h.listed(prediction)).incentives,{canAdd:false,backedOutcomeId:'o1',options:[{outcomeId:'o1',amount:'0',backers:null},{outcomeId:'o2',amount:'0',backers:null}]});
  }
}));
