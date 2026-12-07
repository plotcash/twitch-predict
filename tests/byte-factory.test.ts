import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import express from 'express';
import {Keypair,type Connection} from '@solana/web3.js';
import type {Pool} from 'pg';
import {cloudApp} from '../src/cloud/app.js';
import type {Accounts} from '../src/cloud/accounts.js';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {reconcileTwitchMarkets} from '../src/cloud/plot/twitch.js';
import {providerRouter} from '../src/cloud/provider-router.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {DEVNET_GENESIS} from '../src/markets/byte/program.js';
import {createMarketProviders} from '../src/markets/factory.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

const KEY='byte-test-only';
type Runtime=NonNullable<NonNullable<Parameters<typeof createMarketProviders>[3]>['runtime']>;
/** What the PLOT and Byte providers read from the runtime while being built; nothing here touches an RPC. */
function fakeRuntime(genesis=DEVNET_GENESIS):Runtime{
  return {genesis,program:Keypair.generate().publicKey,mint:Keypair.generate().publicKey,dependencies:{},chain:{},
    sponsorPool:{} as Pool,connection:byteFixture().connection as unknown as Connection,sponsor:Keypair.generate(),
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}},
    close:async()=>{}} as unknown as Runtime;
}
const database={namespace:'factory-test'} as Database;
const build=(env:NodeJS.ProcessEnv,genesis?:string)=>createMarketProviders(database,env,undefined,{runtime:fakeRuntime(genesis)});

test('without PLOT_MARKET_PROVIDER new markets stay on PLOT',async()=>{
  const providers=await build({});
  assert.equal(providers.current.config.id,'solana-devnet');
  assert.throws(()=>providers.get('byte-usdc-devnet'),/unavailable/);
  assert.equal((await build({PLOT_MARKET_PROVIDER:'solana-devnet'})).current.config.id,'solana-devnet');
});

test('Byte with its key becomes the default and PLOT stays registered',async()=>{
  for(const env of [{PLOT_MARKET_PROVIDER:'byte-usdc-devnet',PLOT_BYTE_API_KEY:KEY},{PLOT_MARKET_PROVIDER:'byte-usdc-devnet',BYTE_API_KEY:KEY}]){
    const providers=await build(env);
    assert.equal(providers.current.config.id,'byte-usdc-devnet');
    assert.equal(providers.get('solana-devnet').config.id,'solana-devnet');
    assert.equal(providers.plot?.config.id,'solana-devnet');
  }
});

test('Byte without a key or off devnet refuses to start without showing the key',async t=>{
  const errors=t.mock.method(console,'error',()=>{});
  await assert.rejects(build({PLOT_MARKET_PROVIDER:'byte-usdc-devnet'}),(error:Error)=>/PLOT_BYTE_API_KEY/.test(error.message)&&!error.message.includes(KEY));
  await assert.rejects(build({PLOT_MARKET_PROVIDER:'byte-usdc-devnet',PLOT_BYTE_API_KEY:''}),/PLOT_BYTE_API_KEY/);
  await assert.rejects(build({PLOT_MARKET_PROVIDER:'byte-usdc-devnet',PLOT_BYTE_API_KEY:KEY},'localnet-genesis'),
    (error:Error)=>/devnet/.test(error.message)&&!error.message.includes(KEY));
  // The default with a key on localnet starts PLOT only and says why Byte is missing.
  const providers=await build({PLOT_BYTE_API_KEY:KEY},'localnet-genesis');
  assert.equal(providers.current.config.id,'solana-devnet');
  assert.throws(()=>providers.get('byte-usdc-devnet'),/unavailable/);
  assert.deepEqual(errors.mock.calls.map(call=>call.arguments),[['Byte provider disabled: not devnet']]);
});

test('an unknown provider fails before building anything',async()=>{
  await assert.rejects(build({PLOT_MARKET_PROVIDER:'foo'}),/Unknown PLOT_MARKET_PROVIDER: foo/);
});

test('the PLOT default with a Byte key keeps reading Byte markets',async()=>{
  const providers=await build({PLOT_BYTE_API_KEY:KEY});
  assert.equal(providers.current.config.id,'solana-devnet');
  assert.equal(providers.get('byte-usdc-devnet').config.id,'byte-usdc-devnet');
});

test('with Byte as default, config and packages are PLOT and the config names Byte as current',async()=>{
  const providers=await build({PLOT_MARKET_PROVIDER:'byte-usdc-devnet',PLOT_BYTE_API_KEY:KEY});
  const plot=providers.get('solana-devnet');
  const app=express().use('/api/plot/v1',providerRouter(providers,database,{} as Accounts));
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1`;
  try{
    const config=await fetch(base+'/config');
    assert.equal(config.status,200);
    const byte=providers.get('byte-usdc-devnet');
    assert.deepEqual(await config.json(),JSON.parse(JSON.stringify({...plot.config,current:{id:byte.config.id,asset:byte.config.asset}})));
    const packages=await (await fetch(base+'/packages')).json();
    assert.deepEqual(packages,JSON.parse(JSON.stringify(plot.packages())));
    assert.ok(packages.packages.length>0);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

const env=(namespace:string)=>({AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl,PLOT_NAMESPACE:namespace,PLOT_ONCHAIN_ENABLED:'true',PLOT_ONCHAIN_TWITCH_ENABLED:'true',PLOT_TWITCH_EVENTSUB_SECRET:'byte-factory-test-secret-only'});

test('Byte down: PLOT markets still work, Byte actions answer 503 and the worker moves on',sqlOptions,()=>withDatabase(async(docs,points)=>{
  await initializeManagedIntents(docs.pool);
  let fetched=0;
  const down=(async()=>{fetched++;throw new TypeError('fetch failed');}) as typeof fetch;
  const byte=createByteUsdcProvider({database:docs,key:KEY,env:{},fetch:down,runtime:{genesis:DEVNET_GENESIS,connection:byteFixture().connection as unknown as Connection,
    sponsorPool:docs.pool,sponsor:Keypair.generate(),rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}}}});
  const sent:string[]=[];
  let phase:'open'|'locked'='open';
  const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'},
    marketView:async()=>({chainStatus:phase,options:[{id:'o1',optionIndex:0,stake:'7'},{id:'o2',optionIndex:1,stake:'3'}],streamerBps:100,treasuryBps:200,streamerFee:null,treasuryFee:null}),
    lifecycle:{read:async()=>({phase,pool:10n,sides:2}),lock:async(_b,prediction)=>{sent.push(`lock ${prediction}`);phase='locked';},resolve:async()=>{},cancel:async()=>{}}});
  const providers=new MarketProviders(byte,[plot]);
  const insert=(prediction:string,provider:string,phase:string,closesIn:number,pm:string|null)=>docs.query(
    `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,phase,closes_at,timeout_at,title,outcome_labels,provider_id,provider_market_id,created_at)
     VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,now()+($4*interval '1 second'),now()+interval '1 day','Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,$5,$6,now())`,
    [docs.namespace,prediction,phase,closesIn,provider,pm]);
  // Byte closes first, so the worker meets its failure before the PLOT market.
  await insert('byte-1','byte-usdc-devnet','open',600,'pm_byte_1');
  await insert('plot-1','solana-devnet','locked',3600,null);
  const wallet=Keypair.generate().publicKey.toBase58(),viewer=await points.walletLogin(wallet);
  const app=cloudApp(docs,env(docs.namespace),providers,{stream:{game:async()=>null}});
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1`;
  try{
    // The feed shows the view the worker stored: Byte down writes nothing, PLOT writes its view.
    await marketViewRefresher(docs,providers)();
    fetched=0;
    const list=await fetch(base+'/markets');
    assert.equal(list.status,200);
    const markets=(await list.json()).markets as {predictionId:string;providerId:string;chainStatus:string|null;options:{stake:string|null}[];venue:unknown}[];
    const byId=Object.fromEntries(markets.map(m=>[m.predictionId,m]));
    assert.equal(byId['plot-1'].chainStatus,'open');
    assert.deepEqual(byId['plot-1'].options.map(option=>option.stake),['7','3']);
    // Byte wrote no view, so the feed leaves the market out; its id still reads it without chain data.
    assert.equal(byId['byte-1'],undefined);
    const [byte1]=(await (await fetch(base+'/markets?ids=b1:byte-1')).json()).markets as typeof markets;
    assert.equal(byte1.providerId,'byte-usdc-devnet');
    assert.equal(byte1.chainStatus,null);
    assert.deepEqual(byte1.options.map(option=>option.stake),[null,null]);
    assert.equal(byte1.venue,null);

    const prepare=await fetch(base+'/providers/byte-usdc-devnet/managed-intents',{method:'POST',
      headers:{authorization:`Bearer ${viewer.token}`,'content-type':'application/json','Idempotency-Key':'byte-down-1'},
      body:JSON.stringify({wallet,operation:'place_prediction',parameters:{marketIdentity:twitchMarketHash('b1','byte-1'),option:0,amount:'1000000',sequence:'0'}})});
    assert.equal(prepare.status,503);
    const body=await prepare.text();
    assert.ok(!body.includes(KEY));
    assert.match(body,/Byte is not available right now/);
    assert.ok(fetched>0);

    await assert.rejects(reconcileTwitchMarkets(docs.pool,docs.namespace,id=>providers.get(id).lifecycle),(error:Error)=>!error.message.includes(KEY));
    assert.deepEqual(sent,['lock plot-1']);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
}));
