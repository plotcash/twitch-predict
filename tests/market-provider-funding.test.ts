import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import {USDC_DEVNET} from '../src/cloud/plot/usdc-payment.js';
import {ProviderError} from '../src/markets/provider.js';
import {MarketProviders} from '../src/markets/registry.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

test('a USDC market recovers its checkout and a PLOT market still dispatches claims to PLOT',sqlOptions,()=>withDatabase(async(db,accounts)=>{
  const bettor=await accounts.walletLogin('bettor-wallet');
  const stranger=await accounts.walletLogin('other-wallet');
  const plotId='solana-devnet';
  const byteId='byte-fixture';
  const baseConfig=fixtureProvider().config;
  let orders=0;
  const calls:string[]=[];
  const plot=fixtureProvider({
    config:{...baseConfig,id:plotId,asset:{id:'plot-mint',symbol:'PLOT',decimals:0}},
    invoke:async(action,actor,input)=>{
      assert.equal(actor.wallet,'bettor-wallet');
      assert.equal(input.market?.prediction,action==='action.prepare'?'old-market':undefined);
      calls.push(`plot:${action}`);
      return {id:'claim',mode:'server',status:'confirmed'};
    },
    topUpUsdc:async(wallet,_receiptEmail,requiredUnits)=>{
      assert.equal(wallet,'bettor-wallet');
      assert.equal(requiredUnits,2_625_001n);
      orders++;
      return {orderId:'staging-order',clientSecret:'staging-secret',amountUsd:'2.75',amountUsdc:'2.625001'};
    },
  });
  const byte=fixtureProvider({
    config:{...baseConfig,id:byteId,network:'devnet',asset:{id:USDC_DEVNET,symbol:'USDC',decimals:6}},
    invoke:async(action,actor,input)=>{
      assert.equal(actor.wallet,'bettor-wallet');
      assert.equal(input.market?.prediction,'usdc-market');
      calls.push(`byte:${action}`);
      return {id:'usdc-intent',mode:'server',status:action==='action.submit'?'confirmed':'prepared'};
    },
    fundingTarget:async(actor,market,intentId)=>{
      if(actor.wallet!=='bettor-wallet'||market.prediction!=='usdc-market'||intentId!=='usdc-intent'){
        throw new ProviderError('Intent not found',404);
      }
      return {mint:USDC_DEVNET,requiredUnits:2_625_001n};
    },
  });
  await db.query(`INSERT INTO plot_private.plot_twitch_markets
    (namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id) VALUES
    ($1,'123','old-market','streamer','["0","1"]',now()+interval '1 hour',now()+interval '2 hours',$2),
    ($1,'123','usdc-market','streamer','["0","1"]',now()+interval '1 hour',now()+interval '2 hours',$3)`,
  [db.namespace,plotId,byteId]);
  // The feed lists only markets with a stored view.
  await db.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) VALUES($1,'123','old-market','{}'::jsonb),($1,'123','usdc-market','{}'::jsonb)`,[db.namespace]);
  const app=cloudApp(db,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:'postgres://unused@localhost/test'},new MarketProviders(byte,[plot]));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1`;
  const post=(path:string,body:object,token=bettor.token)=>fetch(root+path,{
    method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body),
  });
  try{
    const read=await fetch(root+'/markets');
    assert.equal(read.status,200);
    const {markets}=await read.json();
    assert.deepEqual(new Map(markets.map((market:{providerId:string;asset:{symbol:string}})=>[market.providerId,market.asset.symbol])),new Map([[plotId,'PLOT'],[byteId,'USDC']]));
    const actions='/markets/123/usdc-market/actions';
    const intent=await post(actions,{operation:'bet',amount:'2625001'});
    assert.equal(intent.status,200);
    assert.equal((await intent.json()).id,'usdc-intent');
    const path=actions+'/usdc-intent/onramp';
    const receipt={receiptEmail:'buyer@example.com'};
    assert.equal((await post(path,receipt,stranger.token)).status,404);
    assert.equal((await post(path,{...receipt,amount:'1'})).status,400);
    const checkout=await post(path,receipt);
    assert.equal(checkout.status,200);
    assert.equal((await checkout.json()).orderId,'staging-order');
    const recovered=await post(path,receipt);
    assert.equal((await recovered.json()).orderId,'staging-order');
    assert.equal(orders,1);
    assert.equal((await post(actions+'/usdc-intent/submit',{})).status,200);
    await db.query("UPDATE plot_private.plot_twitch_markets SET closes_at=now() WHERE namespace=$1 AND prediction='usdc-market'",[db.namespace]);
    assert.equal((await post(path,receipt)).status,409);
    assert.equal((await post('/markets/123/old-market/actions',{operation:'claim'})).status,200);
    assert.equal((await post('/managed-intents',{operation:'claim'})).status,200);
    // The bet sheet warms the rent through the PLOT provider, not as an intent id.
    assert.equal((await post('/managed-intents/warm',{wallet:'w',marketIdentity:'c'.repeat(64)})).status,200);
    assert.deepEqual(calls,['byte:action.prepare','byte:action.submit','plot:action.prepare','plot:intent.prepare','plot:intent.warm']);
  }finally{
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
}));
