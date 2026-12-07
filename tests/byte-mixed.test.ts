import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import {registerOperatorMarket} from '../src/cloud/create-market.js';
import {payFinishedMarkets,reconcileTwitchMarkets} from '../src/cloud/plot/twitch.js';
import type {MarketProvider} from '../src/markets/provider.js';
import {MarketProviders} from '../src/markets/registry.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

type Phase='open'|'locked'|'resolved'|'canceled';
/** A provider that records every lifecycle call and lists, as positions, exactly the markets it created. */
function spy(id:string,symbol:string,decimals:number){
  const calls:string[]=[],phases=new Map<string,Phase>(),created:string[]=[];
  const provider:MarketProvider=fixtureProvider({
    config:{id,network:'devnet',asset:{id:symbol,symbol,decimals},execution:'solana'},
    account:async wallet=>({wallet,balance:'0',readStatus:'finalized',positions:created.map(marketId=>({marketId,optionId:'0',optionIndex:0,sequence:'0',stake:'1',payout:null,claimed:false,chainStatus:phases.get(marketId.slice(marketId.indexOf(':')+1))??'open'}))}),
    lifecycle:{
      exists:async(_b,prediction)=>phases.has(prediction),
      create:async input=>{calls.push(`create ${input.prediction}`);created.push(`${input.broadcaster}:${input.prediction}`);phases.set(input.prediction,'open');return `sig-${calls.length}`;},
      read:async(_b,prediction)=>({phase:phases.get(prediction)??'open',pool:10n,sides:2}),
      lock:async(_b,prediction)=>{calls.push(`lock ${prediction}`);phases.set(prediction,'locked');},
      resolve:async(_b,prediction,winner)=>{calls.push(`resolve ${prediction} ${winner}`);phases.set(prediction,'resolved');},
      cancel:async(_b,prediction)=>{calls.push(`cancel ${prediction}`);phases.set(prediction,'canceled');},
      payOut:async(_b,prediction)=>{calls.push(`payOut ${prediction}`);return 0;},
    },
  });
  return {provider,calls};
}

const env=(namespace:string)=>({AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl,PLOT_NAMESPACE:namespace,PLOT_ONCHAIN_ENABLED:'true',PLOT_ONCHAIN_TWITCH_ENABLED:'true',PLOT_TWITCH_EVENTSUB_SECRET:'byte-mixed-test-secret-only'});
const stream={game:async()=>({id:'33214',name:'Fortnite'})};

async function serve(app:ReturnType<typeof cloudApp>,work:(base:string)=>Promise<void>){
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  try{await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);}
  finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}

test('switching the default to Byte sends new markets to Byte and leaves the open PLOT market on PLOT',sqlOptions,()=>withDatabase(async(docs,points)=>{
  const owner=await points.walletLogin('owner-wallet');
  await points.linkTwitch(owner.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
  await docs.pool.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[docs.namespace,(await points.me(owner.token)).id]);
  const viewer=await points.walletLogin('viewer-wallet');
  const plot=spy('solana-devnet','PLOT',0),byte=spy('byte-usdc-devnet','USDC',6);
  const post=(base:string,path:string,body:object)=>fetch(base+path,{method:'POST',headers:{authorization:`Bearer ${owner.token}`,'content-type':'application/json'},body:JSON.stringify(body)});
  const providerOf=async(prediction:string)=>(await docs.query<{provider_id:string}>(
    'SELECT provider_id FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[docs.namespace,prediction])).rows[0]?.provider_id;

  // Before the switch: PLOT is the default (Byte only registered) and a market with a viewer's position is open.
  let plotMarket='';
  await serve(cloudApp(docs,env(docs.namespace),new MarketProviders(plot.provider,[byte.provider]),{stream}),async base=>{
    const created=await post(base,'/api/plot/manage/create',{title:'PLOT market',options:['Sí','No'],durationSeconds:30,intentId:randomUUID()});
    assert.equal(created.status,201);
    plotMarket=(await created.json()).id;
  });
  assert.equal(await providerOf(plotMarket),'solana-devnet');
  assert.deepEqual(plot.calls,[`create ${plotMarket}`]);

  // After the switch: Byte is the default and PLOT stays registered.
  const providers=new MarketProviders(byte.provider,[plot.provider]);
  const register={broadcaster:'123',prediction:'twitch-1',outcomes:['0','1'],closesAt:new Date(Date.now()+600_000).toISOString(),timeoutAt:new Date(Date.now()+86_400_000).toISOString()};
  let manual='';
  await serve(cloudApp(docs,env(docs.namespace),providers,{stream}),async base=>{
    const created=await post(base,'/api/plot/manage/create',{title:'Byte market',options:['Sí','No'],durationSeconds:600,intentId:randomUUID()});
    assert.equal(created.status,201);
    manual=(await created.json()).id;
    assert.equal((await post(base,'/api/plot/v1/markets',register)).status,201);
  });
  const operator=await registerOperatorMarket(docs,{id:'456',login:'lol',displayName:'LoL'},'operator-wallet',
    {title:'LoL market',options:['Blue','Red'],durationSeconds:600,intentId:randomUUID()},Date.now(),providers.current.config.id);
  for(const prediction of [manual,'twitch-1',operator])assert.equal(await providerOf(prediction),'byte-usdc-devnet',prediction);
  assert.equal(await providerOf(plotMarket),'solana-devnet');

  // The streamer resolves the PLOT market; the worker drives it with the PLOT lifecycle until it is paid.
  await docs.query("UPDATE plot_private.plot_twitch_markets SET phase='resolved',winner='0' WHERE namespace=$1 AND prediction=$2",[docs.namespace,plotMarket]);
  const {rows:[closes]}=await docs.query<{at:Date}>('SELECT closes_at AS at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[docs.namespace,plotMarket]);
  const lifecycle=(id:string)=>providers.get(id).lifecycle;
  for(let cycle=0;cycle<4;cycle++){
    await reconcileTwitchMarkets(docs.pool,docs.namespace,lifecycle,closes.at.getTime()+60_000);
    await payFinishedMarkets(docs.pool,docs.namespace,lifecycle);
  }
  assert.deepEqual(plot.calls,[`create ${plotMarket}`,`lock ${plotMarket}`,`resolve ${plotMarket} 0`,`payOut ${plotMarket}`]);
  const {rows:[paid]}=await docs.query<{settled:boolean;paid:boolean}>(
    'SELECT chain_settled_at IS NOT NULL AS settled,payouts_settled_at IS NOT NULL AS paid FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[docs.namespace,plotMarket]);
  assert.deepEqual(paid,{settled:true,paid:true});
  assert.ok(byte.calls.every(call=>!call.includes(plotMarket)));
  assert.deepEqual(new Set(byte.calls.filter(call=>call.startsWith('create ')).map(call=>call.slice(7))),new Set([manual,'twitch-1',operator]));

  // "My bets" reads each lane separately: the default account is PLOT, Byte answers only for its own markets.
  await serve(cloudApp(docs,env(docs.namespace),providers,{stream}),async base=>{
    const account=async(query:string)=>{
      const response=await fetch(`${base}/api/plot/v1/account${query}`,{headers:{authorization:`Bearer ${viewer.token}`}});
      assert.equal(response.status,200);
      return ((await response.json()).positions as {marketId:string;chainStatus:string}[]);
    };
    assert.deepEqual(await account(''),await account('?providerId=solana-devnet'));
    assert.deepEqual((await account('')).map(position=>[position.marketId,position.chainStatus]),[[`123:${plotMarket}`,'resolved']]);
    assert.deepEqual(new Set((await account('?providerId=byte-usdc-devnet')).map(position=>position.marketId)),new Set([`123:${manual}`,'123:twitch-1',`456:${operator}`]));
  });
}));
