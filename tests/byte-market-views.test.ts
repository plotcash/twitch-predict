import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,type Connection} from '@solana/web3.js';
import type {Database} from '../src/cloud/database.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {DEVNET_GENESIS} from '../src/markets/byte/program.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

type Failure=503|404|429|'network'|'hang';
/** A Byte provider over the fixture; `failing` makes the market GET of a pm fail as Byte or the network would. */
async function harness(database:Database,initial:Parameters<typeof byteFixture>[0]={}){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(initial),clock={now:Date.now()},failing=new Map<string,Failure>();
  let inFlight=0,maxInFlight=0;
  const gets=new Map<string,number>(),hung=new Set<()=>void>();
  const fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    const pm=/^\/api\/partner\/markets\/([^/]+)$/.exec(new URL(String(input)).pathname)?.[1];
    if(!pm||(init?.method??'GET')!=='GET')return fixture.fetch(input,init);
    inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);gets.set(pm,(gets.get(pm)??0)+1);
    try{
      await new Promise(resolve=>setTimeout(resolve,5));
      const failure=failing.get(pm);
      if(failure==='network')throw new TypeError('fetch failed');
      if(failure==='hang')await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);hung.delete(done);resolve();},timer=setTimeout(done,2_000);hung.add(done);}); // far past any test's time limit
      if(failure==='hang'&&failing.get(pm)==='network')throw new TypeError('fetch failed'); // Byte gave up while hung
      if(failure&&failure!=='hang')return new Response('{"error":"x"}',{status:failure});
      return await fixture.fetch(input,init);
    }finally{inFlight--;}
  }) as typeof globalThis.fetch;
  const provider=createByteUsdcProvider({database,key:fixture.key,env:{},fetch,now:()=>clock.now,runtime:{connection:fixture.connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}}}});
  const later=()=>{clock.now+=4_000;}; // past the 3 s market cache
  const insert=(prediction:string,close:Date)=>database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
    VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,[database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
  const market=async(prediction:string)=>{
    const close=new Date(clock.now+600_000);await insert(prediction,close);
    const pm=await provider.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    const m=fixture.state.markets.find(entry=>entry.id===pm)!;m.closeMs=close.getTime();return m;
  };
  const release=()=>{for(const done of [...hung])done();};
  return {fixture,clock,provider,later,market,insert,failing,gets,release,maxInFlight:()=>maxInFlight};
}
const refs=(...predictions:string[])=>predictions.map(prediction=>({broadcaster:'b1',prediction}));

test('Byte marketView reads the market row once and keeps the phase rules',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('view');
  Object.assign(m,{pools:[300_000n,0n],total:300_000n});h.later();
  const query=database.query.bind(database);let rowReads=0;
  database.query=((sql:string,values?:unknown[])=>{if(/FROM plot_private\.plot_twitch_markets/.test(sql))rowReads++;return query(sql,values);}) as typeof database.query;
  const view=await h.provider.marketView('b1','view');
  assert.equal(rowReads,1,'one row read per market');
  assert.deepEqual(view,{chainStatus:'open',options:[{id:'o1',optionIndex:0,stake:'300000'},{id:'o2',optionIndex:1,stake:'0'}],
    streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,venue:{by:'Byte',account:m.chain.market,minBet:'100000',maxBet:'25000000',maxPool:'500000000'}});
  // lifecycle.read answers what it did before.
  assert.deepEqual(await h.provider.lifecycle.read('b1','view'),{phase:'open',pool:300_000n,sides:1});
  h.clock.now=m.closeMs;h.later();
  assert.deepEqual(await h.provider.marketViews(refs('view')),[{status:'view',view:{...view,chainStatus:'locked'}}]);
  assert.deepEqual(await h.provider.lifecycle.read('b1','view'),{phase:'locked',pool:300_000n,sides:1});
  Object.assign(m,{status:'resolved',winner:0});h.later();
  assert.equal((await h.provider.marketView('b1','view')).chainStatus,'resolved');
  assert.deepEqual(await h.provider.lifecycle.read('b1','view'),{phase:'resolved',winner:'o1',pool:300_000n,sides:1});
  Object.assign(m,{status:'invalid',winner:null});h.later();
  assert.equal((await h.provider.marketView('b1','view')).chainStatus,'canceled');
  assert.deepEqual(await h.provider.lifecycle.read('b1','view'),{phase:'canceled',pool:300_000n,sides:1});
}));

test('Byte marketView caches the RPC market account read for a few seconds',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('cached-view');
  const original=h.fixture.connection.getAccountInfo;let reads=0;
  h.fixture.connection.getAccountInfo=async(address)=>{if((typeof address==='string'?address:address.toBase58())===m.chain.market)reads++;return original(address);};
  h.later();
  await h.provider.marketView('b1','cached-view');
  await h.provider.marketView('b1','cached-view');
  assert.equal(reads,1,'two views inside the window read the account once');
  h.later();
  await h.provider.marketView('b1','cached-view');
  assert.equal(reads,2,'after the window the account is read again');
}));

test('Byte marketViews classifies each market: absent, ambiguous → unavailable, rejected/mismatch → invalid',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const ok=await h.market('ok'),down=await h.market('down'),offline=await h.market('offline'),gone=await h.market('gone'),busy=await h.market('busy');
  await h.market('wide');
  await h.insert('uncreated',new Date(h.clock.now+600_000));
  await database.query(`UPDATE plot_private.plot_twitch_markets SET outcomes='["o1","o2","o3"]' WHERE namespace=$1 AND prediction='wide'`,[database.namespace]);
  h.failing.set(down.id,503);h.failing.set(offline.id,'network');h.failing.set(gone.id,404);h.failing.set(busy.id,429);
  h.later();
  const reads=await h.provider.marketViews(refs('ok','uncreated','down','offline','gone','wide','busy'));
  assert.deepEqual(reads.map(read=>read.status),['view','absent','unavailable','unavailable','invalid','invalid','unavailable']);
  assert.equal(reads[0].status==='view'&&reads[0].view.venue?.account,ok.chain.market);
  // A failing market never rejects the batch, and the next read sees it once Byte answers again.
  h.failing.clear();h.later();
  assert.deepEqual((await h.provider.marketViews(refs('down','offline','gone'))).map(read=>read.status),['view','view','view']);
}));

test('Byte marketViews: a paused config invalidates every market',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  await h.market('a');await h.market('b');
  h.fixture.state.config={programId:'paused'};h.clock.now+=61_000; // past the 60 s config cache
  assert.deepEqual((await h.provider.marketViews(refs('a','b'))).map(read=>read.status),['invalid','invalid']);
}));

test('Byte marketViews reads at most 10 markets at a time and keeps the order',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const names=Array.from({length:12},(_,i)=>`m${i}`),created=[];
  for(const name of names)created.push(await h.market(name));
  h.later();
  const reads=await h.provider.marketViews(refs(...names));
  assert.deepEqual(reads.map(read=>read.status==='view'?read.view.venue?.account:read.status),created.map(m=>m.chain.market));
  assert.ok(h.maxInFlight()<=10,`at most 10 Byte reads in flight, saw ${h.maxInFlight()}`);
  assert.ok(h.maxInFlight()>1,'the batch reads in parallel');
}));

test('Byte marketViews answers within its time limit: a hung market is unavailable and the rest keep being read',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const hung=await h.market('hung'),names=Array.from({length:11},(_,i)=>`m${i}`),created=[];
  for(const name of names)created.push(await h.market(name));
  h.failing.set(hung.id,'hang');h.later();
  const started=Date.now(),reads=await h.provider.marketViews(refs('hung',...names),{timeoutMs:300});
  assert.ok(Date.now()-started<1_000,`answered after ${Date.now()-started} ms`);
  assert.deepEqual(reads.map(read=>read.status==='view'?read.view.venue?.account:read.status),['unavailable',...created.map(m=>m.chain.market)]);
}));

test('Byte marketViews keeps at most 10 reads in flight across calls: a market still being read is unavailable and not asked again',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const names=Array.from({length:12},(_,i)=>`h${i}`),created=[];
  for(const name of names){const m=await h.market(name);created.push(m);h.failing.set(m.id,'hang');}
  h.later();
  for(let call=0;call<3;call++){
    const reads=await h.provider.marketViews(refs(...names),{timeoutMs:100});
    assert.deepEqual(reads.map(read=>read.status),names.map(()=>'unavailable'));
  }
  assert.equal(h.maxInFlight(),10,'reads abandoned by an earlier call still hold their slot');
  assert.deepEqual(created.map(m=>h.gets.get(m.id)??0),[1,1,1,1,1,1,1,1,1,1,0,0],'a market in flight is not asked again');
  // Once Byte answers, the slots are free and every market is read again.
  h.failing.clear();h.release();await new Promise(resolve=>setTimeout(resolve,20));h.later();
  const reads=await h.provider.marketViews(refs(...names),{timeoutMs:1_000});
  assert.deepEqual(reads.map(read=>read.status==='view'?read.view.venue?.account:read.status),created.map(m=>m.chain.market));
  assert.ok(h.maxInFlight()<=10,`at most 10 Byte reads in flight, saw ${h.maxInFlight()}`);
}));

test('Byte marketViews reads a market Byte left unanswered after the others, so ten hung markets never starve a healthy one',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const names=Array.from({length:10},(_,i)=>`h${i}`),hung=[];
  for(const name of names){const m=await h.market(name);hung.push(m);h.failing.set(m.id,'hang');}
  const ok=await h.market('ok');h.later();
  const first=await h.provider.marketViews(refs(...names,'ok'),{timeoutMs:100});
  assert.equal(first[10].status,'unavailable','the ten hung reads hold every slot');
  // Byte times the hung reads out; they are still slow on the next cycle.
  for(const m of hung)h.failing.set(m.id,'network');
  h.release();await new Promise(resolve=>setTimeout(resolve,20));
  for(const m of hung)h.failing.set(m.id,'hang');
  h.later();
  const second=await h.provider.marketViews(refs(...names,'ok'),{timeoutMs:100});
  assert.equal(second[10].status==='view'&&second[10].view.venue?.account,ok.chain.market);
  assert.ok(h.maxInFlight()<=10,`at most 10 Byte reads in flight, saw ${h.maxInFlight()}`);
  h.release();
}));

test('Byte marketViews also reads after the others a market that answered only after the time limit',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const names=Array.from({length:10},(_,i)=>`s${i}`),slow=[];
  for(const name of names){const m=await h.market(name);slow.push(m);h.failing.set(m.id,'hang');}
  const ok=await h.market('ok');h.later();
  assert.equal((await h.provider.marketViews(refs(...names,'ok'),{timeoutMs:100}))[10].status,'unavailable');
  // The slow reads land with a valid answer, past the limit; they are still slow on the next cycle.
  h.failing.clear();h.release();await new Promise(resolve=>setTimeout(resolve,20));
  for(const m of slow)h.failing.set(m.id,'hang');
  h.later();
  const second=await h.provider.marketViews(refs(...names,'ok'),{timeoutMs:100});
  assert.equal(second[10].status==='view'&&second[10].view.venue?.account,ok.chain.market);
  h.release();
}));

test('the refresher writes the healthy Byte markets while one hangs',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  await h.market('healthy');const hung=await h.market('hung');
  h.failing.set(hung.id,'hang');h.later();
  await marketViewRefresher(database,new MarketProviders(h.provider),{timeoutMs:300})();
  const {rows}=await database.query<{prediction:string}>('SELECT prediction FROM plot_private.plot_market_views WHERE namespace=$1',[database.namespace]);
  assert.deepEqual(rows.map(row=>row.prediction),['healthy']);
}));
