import {test} from 'node:test';
import {Keypair,PublicKey} from '@solana/web3.js';
import assert from 'node:assert/strict';
import type {Database} from '../src/cloud/database.js';
import {reconcileTwitchMarket,type MarketSettled} from '../src/cloud/plot/twitch.js';
import {BytePartnerClient} from '../src/markets/byte/partner-client.js';
import {byteLifecycle,type ByteLifecycleDeps} from '../src/markets/byte/lifecycle.js';
import {unlinkedByteMarkets} from '../src/markets/byte/unlinked.js';
import {ProviderError} from '../src/markets/provider.js';
import {byteFixture,type FixtureMarket} from './fixtures/byte-transport.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const STREAMER=Keypair.generate().publicKey.toBase58();
const SWIG_STREAMER=PublicKey.findProgramAddressSync([Buffer.from('swig')],new PublicKey('11111111111111111111111111111111'))[0].toBase58();
type Alert={event:string;broadcaster:string;prediction:string;detail?:string;reason?:string;status?:number};
type Setup=Parameters<typeof byteFixture>[0];

async function harness(database:Database,initial:Setup={},wrap:(d:ByteLifecycleDeps)=>ByteLifecycleDeps=d=>d){
  const fixture=byteFixture(initial);
  const clock={now:Date.now()};
  const alerts:Alert[]=[];
  const settled:string[]=[];
  const partner=new BytePartnerClient({key:fixture.key,fetch:fixture.fetch,now:()=>clock.now});
  const lifecycle=byteLifecycle(wrap({database,partner,connection:fixture.connection as unknown as ByteLifecycleDeps['connection'],
    alert:(event,m)=>{alerts.push({event,...m});},now:()=>clock.now}));
  const key=(prediction:string)=>[database.namespace,'b1',prediction];
  const insert=async(prediction:string,o:{closeIn?:number;timeoutIn?:number;title?:string|null;labels?:Record<string,string>|null;backed?:string;operatorManaged?:boolean;wallet?:string}={})=>{
    const close=new Date(clock.now+(o.closeIn??600_000)),timeout=new Date(clock.now+(o.timeoutIn??(o.closeIn??600_000)+3_600_000));
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,backed_outcome,operator_managed)
      VALUES($1,$2,$3,$8,'["o1","o2"]',$4,$5,$6,$7::jsonb,'byte-usdc-devnet',$9,$10)`,
    [...key(prediction),close,timeout,o.title===undefined?'Who wins?':o.title,JSON.stringify(o.labels===undefined?{o1:'Win',o2:'Lose'}:o.labels),o.wallet??STREAMER,o.backed??null,o.operatorManaged??false]);
  };
  const row=async(prediction:string)=>(await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',key(prediction))).rows[0];
  const cycle=async(prediction:string,at=clock.now)=>reconcileTwitchMarket(database.pool,database.namespace,lifecycle,await row(prediction) as Parameters<typeof reconcileTwitchMarket>[3],at,
    ((_,result)=>settled.push(`${prediction}:${result}`)) as MarketSettled);
  const command=async(prediction:string,operation='create')=>(await database.query('SELECT signature,sent_at FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4',[...key(prediction),operation])).rows[0] as {signature:string|null;sent_at:Date|null}|undefined;
  const age=async(prediction:string,operation='create')=>{await database.query(`UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation=$4`,[...key(prediction),operation]);};
  const posts=()=>fixture.state.calls.filter(call=>call==='POST /api/partner/markets').length;
  const market=(id:string)=>fixture.state.markets.find(m=>m.id===id)!;
  /** Creates the market on Byte and returns its fixture entry, with `closeMs` equal to the Plot close. */
  const created=async(prediction:string,o:Parameters<typeof insert>[1]={})=>{
    await insert(prediction,o);
    assert.equal(await cycle(prediction),'submitted');
    const r=await row(prediction);
    assert.match(r.provider_market_id,/^pm_/);
    const m=market(r.provider_market_id);
    m.closeMs=new Date(r.closes_at).getTime();
    return m;
  };
  const setPhase=async(prediction:string,phase:string,winner:string|null=null)=>{await database.query('UPDATE plot_private.plot_twitch_markets SET phase=$4,winner=$5 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[...key(prediction),phase,winner]);};
  return {fixture,clock,alerts,settled,lifecycle,insert,row,cycle,command,age,posts,market,created,setPhase};
}
const later=(h:{clock:{now:number}},ms=4_000)=>{h.clock.now+=ms;}; // past the 3 s market cache

test('a provider_market_id that is not a pm_ id is treated as unlinked and replaced by a real creation',sqlOptions,()=>withDatabase(async database=>{
 const h=await harness(database);
 await h.insert('bad-link');
 await database.query("UPDATE plot_private.plot_twitch_markets SET provider_market_id='void' WHERE namespace=$1 AND broadcaster='b1' AND prediction='bad-link'",[database.namespace]);
 assert.equal(await h.lifecycle.exists!('b1','bad-link'),false);
 assert.equal(await h.cycle('bad-link'),'submitted');
 assert.equal(h.posts(),1);
 const row=await h.row('bad-link');
 assert.match(row.provider_market_id,/^pm_/);
 assert.equal(await h.lifecycle.exists!('b1','bad-link'),true);
}));

test('creates a USDC market and stores pm_',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  await h.insert('manual');
  assert.equal(await h.cycle('manual'),'submitted');
  assert.equal(h.posts(),1);
  const created=h.fixture.state.markets[0];
  assert.deepEqual(created.options,['Win','Lose']);
  assert.equal(created.title,'Who wins?');
  assert.equal(created.currency,'usdc');
  assert.match(created.id,/^pm_/);
  assert.equal((await h.row('manual')).provider_market_id,created.id);
  assert.equal((await h.command('manual'))?.signature,created.id);
  assert.deepEqual(h.alerts,[]);
  assert.equal(await h.lifecycle.exists!('b1','manual'),true);
}));

test('a lost create response is sent again once with the same key and links the replayed market',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:'timeout'}});
  await h.insert('lost');
  assert.equal(await h.cycle('lost'),'submitted');
  assert.equal(h.posts(),2);
  assert.equal(h.fixture.state.markets.length,1,'Byte replayed the market instead of creating another');
  const pm=h.fixture.state.markets[0].id;
  assert.equal((await h.row('lost')).provider_market_id,pm);
  assert.equal((await h.command('lost'))?.signature,pm);
  assert.deepEqual(h.alerts,[]);
}));

test('a create still unconfirmed after one resend is never resent again and ends never_created',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:'timeout-always'}});
  await h.insert('lost',{closeIn:300_000});
  assert.equal(await h.cycle('lost'),'submitted');
  assert.equal(h.posts(),2);
  assert.match((await h.command('lost'))?.signature??'',/^ambiguous:[0-9a-f]{32}$/);
  assert.equal((await h.row('lost')).provider_market_id,null);
  assert.deepEqual(h.alerts,[{event:'create_ambiguous',broadcaster:'b1',prediction:'lost'}]);
  assert.equal(await h.cycle('lost'),'waiting');
  await h.age('lost');
  assert.equal(await h.cycle('lost'),'waiting');
  assert.equal(h.posts(),2,'no third POST after 121 s');
  assert.equal(h.alerts.length,1,'alerted once');
  const close=new Date((await h.row('lost')).closes_at).getTime();
  assert.equal(await h.cycle('lost',close+60_000),'settled');
  assert.deepEqual(h.settled,['lost:never_created']);
  assert.equal(h.posts(),2);
  const ended=await h.row('lost');
  assert.equal(ended.phase,'canceled');
  assert.ok(ended.chain_settled_at&&ended.payouts_settled_at,'settled and paid');
  assert.deepEqual(h.alerts.map(alert=>alert.event),['create_ambiguous'],'an ambiguous create is not a failed one');
}));

test('rejected: is never resent and ends canceled',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:'wrong-currency'}});
  await h.insert('mismatch',{closeIn:300_000});
  assert.equal(await h.cycle('mismatch'),'submitted');
  const pm=h.fixture.state.markets[0].id;
  assert.equal((await h.command('mismatch'))?.signature,`rejected:${pm}`);
  await h.age('mismatch');
  assert.equal(await h.cycle('mismatch'),'waiting');
  assert.equal(h.posts(),1,'no second POST after 121 s');
  const close=new Date((await h.row('mismatch')).closes_at).getTime();
  assert.equal(await h.cycle('mismatch',close+60_000),'settled');
  assert.deepEqual(h.settled,['mismatch:never_created']);
  assert.equal(h.posts(),1);
  const ended=await h.row('mismatch');
  assert.equal(ended.phase,'canceled');
  assert.equal(ended.provider_market_id,null);
  assert.ok(ended.chain_settled_at&&ended.payouts_settled_at,'settled and paid');
  assert.deepEqual(h.alerts.map(alert=>alert.event),['create_mismatch'],'a rejected create is not a failed one');
}));

test('bounties of a streamer market with a backed option go to the streamer wallet',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  await h.created('backed',{backed:'o1'});
  await h.created('unbacked');
  await h.created('operator',{backed:'o1',operatorManaged:true});
  assert.deepEqual(h.fixture.state.markets.map(m=>m.incentiveWallet),[STREAMER,null,null],'operator markets hold Plot\'s wallet, so they take no bounties');
}));

test('bounties of a streamer with an off-curve (Crossmint) wallet go to that wallet',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  await h.insert('swig',{backed:'o1',wallet:SWIG_STREAMER});
  assert.equal(await h.cycle('swig'),'submitted');
  assert.equal(h.fixture.state.markets.length,1);
  assert.equal(h.fixture.state.markets[0].incentiveWallet,SWIG_STREAMER);
  assert.equal((await h.row('swig')).provider_market_id,h.fixture.state.markets[0].id);
  assert.deepEqual(h.alerts,[]);
}));

test('a market that pays bounties to another wallet is never linked',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:'wrong-incentive-wallet'}});
  await h.insert('other',{backed:'o1'});
  assert.equal(await h.cycle('other'),'submitted');
  const pm=h.fixture.state.markets[0].id;
  assert.equal((await h.row('other')).provider_market_id,null);
  assert.equal((await h.command('other'))?.signature,`rejected:${pm}`);
  assert.deepEqual(h.alerts.map(alert=>alert.event),['create_mismatch']);
}));

test('wrong currency/options/owner is never linked nor resent',sqlOptions,()=>withDatabase(async database=>{
  for(const failure of ['wrong-currency','wrong-owner'] as const){
    const h=await harness(database,{failNext:{create:failure}});
    await h.insert(failure);
    assert.equal(await h.cycle(failure),'submitted');
    const pm=h.fixture.state.markets[0].id;
    assert.equal((await h.row(failure)).provider_market_id,null,failure);
    assert.equal((await h.command(failure))?.signature,`rejected:${pm}`,failure);
    assert.deepEqual(h.alerts.map(alert=>alert.event),['create_mismatch'],failure);
    await h.age(failure);
    assert.equal(await h.cycle(failure),'waiting');
    assert.equal(h.posts(),1,`${failure} is not resent`);
    assert.ok(!JSON.stringify(h.alerts).includes(h.fixture.key));
  }
}));

test('a failure after Byte created the market is never resent',sqlOptions,()=>withDatabase(async database=>{
  // The RPC check, the market address or the database fail once Byte answered: the creation is ambiguous, never retried.
  const failures:Record<string,(d:ByteLifecycleDeps)=>ByteLifecycleDeps>={
    rpc:d=>({...d,connection:{...d.connection,getAccountInfo:async()=>{throw new Error('fetch failed');}}}),
    database:d=>({...d,database:Object.assign(Object.create(d.database) as Database,{query:(sql:string,values?:unknown[])=>
      sql.startsWith('UPDATE plot_private.plot_twitch_markets')?Promise.reject(new Error('connection terminated')):d.database.query(sql,values)})}),
  };
  for(const [failure,wrap] of Object.entries(failures)){
    const h=await harness(database,{},wrap);
    await h.insert(failure);
    assert.equal(await h.cycle(failure),'submitted',failure);
    const pm=h.fixture.state.markets[0].id;
    assert.match((await h.command(failure))?.signature??'',/^ambiguous:[0-9a-f]{32}$/,failure);
    assert.equal((await h.row(failure)).provider_market_id,null,failure);
    assert.deepEqual(h.alerts,[{event:'create_ambiguous',broadcaster:'b1',prediction:failure,detail:pm}],failure);
    await h.age(failure);
    assert.equal(await h.cycle(failure),'waiting',failure);
    assert.equal(h.posts(),1,`${failure}: no second POST after 121 s`);
  }
}));

test('a market address that is not a public key is rejected, never resent',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const original=h.fixture.fetch;
  // Passes the base58 shape check but decodes to more than 32 bytes.
  const invalid='z'.repeat(44);
  const lifecycle=byteLifecycle({database,partner:new BytePartnerClient({key:h.fixture.key,fetch:(async(input:string|URL|Request,init?:RequestInit)=>{
    const response=await original(input,init);
    if(String(input).endsWith('/api/partner/markets')&&init?.method==='POST'){
      const body=await response.json() as {market:{chain:{market:string}}};
      body.market.chain.market=invalid;
      return Response.json(body,{status:response.status});
    }
    return response;
  }) as typeof fetch}),connection:h.fixture.connection as unknown as ByteLifecycleDeps['connection'],alert:(event,m)=>{h.alerts.push({event,...m});}});
  await h.insert('address');
  const row=await h.row('address') as Parameters<typeof reconcileTwitchMarket>[3];
  assert.equal(await reconcileTwitchMarket(database.pool,database.namespace,lifecycle,row),'submitted');
  const pm=h.fixture.state.markets[0].id;
  assert.equal((await h.command('address'))?.signature,`rejected:${pm}`);
  assert.equal((await h.row('address')).provider_market_id,null);
  assert.deepEqual(h.alerts,[{event:'create_mismatch',broadcaster:'b1',prediction:'address',detail:pm}]);
  await h.age('address');
  assert.equal(await reconcileTwitchMarket(database.pool,database.namespace,lifecycle,await h.row('address') as Parameters<typeof reconcileTwitchMarket>[3]),'waiting');
  assert.equal(h.posts(),1);
}));

test('a 4xx create is retried after 120 s',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:409}});
  await h.insert('conflict');
  await assert.rejects(h.cycle('conflict'),(error:Error&{kind?:string;status?:number})=>error.kind==='rejected'&&error.status===409);
  assert.equal(h.posts(),1);
  assert.equal((await h.command('conflict'))?.signature,null);
  assert.equal(await h.cycle('conflict'),'waiting');
  assert.equal(h.posts(),1,'never two POSTs within 120 s');
  await h.age('conflict');
  assert.equal(await h.cycle('conflict'),'submitted');
  assert.equal(h.posts(),2);
  assert.match((await h.row('conflict')).provider_market_id,/^pm_/);
}));

test('a create refused by the partner quota keeps its 429 for the operator and links on a retry once a slot frees',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{createQuota:1});
  const busy=await h.created('busy');
  await h.insert('next');
  await assert.rejects(h.cycle('next'),(error:Error&{status?:number})=>error.status===429);
  assert.deepEqual(h.alerts,[{event:'create_failed',broadcaster:'b1',prediction:'next',reason:'rejected',status:429}]);
  assert.deepEqual((await database.query("SELECT failure FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster='b1' AND prediction='next' AND operation='create'",[database.namespace])).rows[0].failure,{reason:'rejected',status:429});
  busy.openMs-=86_400_000; // A day later Byte stops counting it.
  h.clock.now+=121_000;
  await h.age('next');
  assert.equal(await h.cycle('next'),'submitted');
  assert.equal(h.posts(),3);
  assert.match((await h.row('next')).provider_market_id,/^pm_/);
  assert.equal(h.alerts.length,1,'the retry is not a new failure');
}));

test('a retry keeps the last failure visible while the new attempt runs',sqlOptions,()=>withDatabase(async database=>{
  let release!:()=>void,started!:()=>void,hold=false;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const waiting=new Promise<void>(resolve=>{started=resolve;});
  const h=await harness(database,{failNext:{create:409}},d=>{
    const partner=Object.create(d.partner) as ByteLifecycleDeps['partner'];
    partner.config=async()=>{if(hold){started();await gate;}return d.partner.config();};
    return {...d,partner};
  });
  await h.insert('retry',{title:'retry'});
  await assert.rejects(h.cycle('retry'));
  assert.deepEqual((await unlinkedByteMarkets(database)).find(m=>m.title==='retry')?.failure,{reason:'rejected',status:409});
  await h.age('retry');
  hold=true;
  const retry=h.cycle('retry');
  try{
    await waiting;
    assert.deepEqual((await unlinkedByteMarkets(database)).find(m=>m.title==='retry')?.failure,{reason:'rejected',status:409});
  }finally{release();}
  assert.equal(await retry,'submitted');
  assert.match((await h.row('retry')).provider_market_id,/^pm_/);
}));

test('a failure saving the create reason is logged without secrets',sqlOptions,()=>withDatabase(async database=>{
  const secret='connection terminated by the secret host';
  const h=await harness(database,{failNext:{create:409}},d=>({
    ...d,
    database:Object.assign(Object.create(d.database) as Database,{
      query:(sql:string,values?:unknown[])=>sql.startsWith('UPDATE plot_private.plot_chain_commands SET failure')
        ?Promise.reject(new Error(secret)):d.database.query(sql,values)
    })
  }));
  const logs:string[]=[];
  const original=console.error;
  console.error=(...args:unknown[])=>{logs.push(args.map(String).join(' '));};
  try{
    await h.insert('unsaved');
    await assert.rejects(h.cycle('unsaved'),(error:Error&{status?:number})=>error.status===409);
  }finally{console.error=original;}
  assert.equal(logs.length,1);
  assert.deepEqual(JSON.parse(logs[0]),{event:'byte_failure_save_failed',broadcaster:'b1',prediction:'unsaved',reason:'rejected',status:409});
  assert.ok(!logs[0].includes(secret)&&!logs[0].includes(h.fixture.key),'the log carries no message nor key');
}));

test('a create still unconfirmed keeps its last status for the operator',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:'500-always'}});
  await h.insert('down');
  assert.equal(await h.cycle('down'),'submitted');
  assert.deepEqual(h.alerts,[{event:'create_ambiguous',broadcaster:'b1',prediction:'down',status:500}]);
  assert.deepEqual((await database.query("SELECT failure FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster='b1' AND prediction='down' AND operation='create'",[database.namespace])).rows[0].failure,{reason:'unavailable',status:500});
}));

test('a window out of range never reaches Byte',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  await h.insert('short',{closeIn:30_000});
  await h.insert('long',{closeIn:605_000_000});
  for(const prediction of ['short','long']){
    await assert.rejects(h.cycle(prediction),(error:unknown)=>error instanceof ProviderError);
    assert.equal((await h.row(prediction)).provider_market_id,null);
  }
  assert.deepEqual(h.fixture.state.calls,[]);
}));

test('a failed create alerts create_failed with a closed reason',sqlOptions,()=>withDatabase(async database=>{
  const text='connection terminated by the secret host';
  // The first read of the row (`exists`) works; the one inside `create` fails.
  const unavailable=(d:ByteLifecycleDeps):ByteLifecycleDeps=>{
    let reads=0;
    return {...d,database:Object.assign(Object.create(d.database) as Database,{
      query:(sql:string,values?:unknown[])=>sql.startsWith('SELECT title')&&++reads>1?Promise.reject(new Error(text)):d.database.query(sql,values)})};
  };
  const cases:{name:string;setup?:Setup;wrap?:(d:ByteLifecycleDeps)=>ByteLifecycleDeps;insert?:Parameters<Awaited<ReturnType<typeof harness>>['insert']>[1];expected:{reason:string;status?:number}}[]=[
    {name:'rejected',setup:{failNext:{create:409}},expected:{reason:'rejected',status:409}},
    {name:'invalid',insert:{title:null},expected:{reason:'invalid',status:409}},
    {name:'window',insert:{closeIn:30_000},expected:{reason:'window',status:422}},
    {name:'config',setup:{config:{mint:'not-usdc'}},expected:{reason:'config',status:503}},
    {name:'unavailable',wrap:unavailable,expected:{reason:'unavailable'}},
  ];
  for(const c of cases){
    const h=await harness(database,c.setup,c.wrap);
    await h.insert(c.name,c.insert);
    await assert.rejects(h.cycle(c.name),c.name);
    assert.deepEqual(h.alerts,[{event:'create_failed',broadcaster:'b1',prediction:c.name,...c.expected}],c.name);
    assert.ok(!JSON.stringify(h.alerts).includes(text)&&!JSON.stringify(h.alerts).includes(h.fixture.key),`${c.name}: no message nor key`);
    assert.equal((await h.command(c.name))?.signature??null,null,`${c.name}: the retry stays possible`);
  }
  // A market that is not there at all.
  const h=await harness(database);
  await assert.rejects(h.lifecycle.create!({broadcaster:'b1',prediction:'ghost',outcomes:['o1','o2'],close:Math.floor(h.clock.now/1000)+600,timeout:0,wallet:STREAMER}));
  assert.deepEqual(h.alerts,[{event:'create_failed',broadcaster:'b1',prediction:'ghost',reason:'invalid',status:404}]);
}));

test('a create Byte keeps failing with a 5xx is ambiguous, not failed',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:'500-always'}});
  await h.insert('down');
  assert.equal(await h.cycle('down'),'submitted');
  assert.deepEqual(h.alerts.map(alert=>alert.event),['create_ambiguous']);
}));

test('failed create, retry, expiry: canceled',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:409}});
  await h.insert('stuck',{closeIn:300_000});
  await assert.rejects(h.cycle('stuck'));
  assert.deepEqual(h.alerts,[{event:'create_failed',broadcaster:'b1',prediction:'stuck',reason:'rejected',status:409}]);
  assert.equal(await h.cycle('stuck'),'waiting');
  assert.equal(h.posts(),1,'nothing is resent before 120 s');
  await h.age('stuck');
  h.fixture.state.failNext={create:409};
  await assert.rejects(h.cycle('stuck'));
  assert.equal(h.posts(),2,'one retry after 120 s');
  assert.equal(h.alerts.length,2);
  const close=new Date((await h.row('stuck')).closes_at).getTime();
  assert.equal(await h.cycle('stuck',close+60_000),'settled');
  assert.deepEqual(h.settled,['stuck:never_created']);
  assert.equal(h.posts(),2,'expiry sends nothing');
  const ended=await h.row('stuck');
  assert.equal(ended.phase,'canceled');
  assert.equal(ended.provider_market_id,null);
  assert.ok(ended.chain_settled_at&&ended.payouts_settled_at,'settled and paid');
}));

test('read maps Byte state, pool and sides',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  await h.insert('read');
  await assert.rejects(h.lifecycle.read('b1','read'),(error:unknown)=>error instanceof ProviderError&&error.status===409);
  assert.equal(await h.cycle('read'),'submitted');
  const m=h.market((await h.row('read')).provider_market_id);
  m.closeMs=h.clock.now+60_000;
  later(h);
  assert.deepEqual(await h.lifecycle.read('b1','read'),{phase:'open',pool:0n,sides:0});
  Object.assign(m,{pools:[300_000n,0n],total:300_000n});
  later(h);
  assert.deepEqual(await h.lifecycle.read('b1','read'),{phase:'open',pool:300_000n,sides:1});
  Object.assign(m,{pools:[300_000n,200_000n],total:500_000n});
  h.clock.now=m.closeMs;
  assert.deepEqual(await h.lifecycle.read('b1','read'),{phase:'locked',pool:500_000n,sides:2});
  Object.assign(m,{status:'resolved',winner:1} satisfies Partial<FixtureMarket>);
  later(h);
  assert.deepEqual(await h.lifecycle.read('b1','read'),{phase:'resolved',winner:'o2',pool:500_000n,sides:2});
  Object.assign(m,{status:'invalid',winner:null} satisfies Partial<FixtureMarket>);
  later(h);
  assert.deepEqual(await h.lifecycle.read('b1','read'),{phase:'canceled',pool:500_000n,sides:2});
  const bound=await h.lifecycle.binding('b1','read');
  assert.equal(bound?.pm,m.id);
  assert.deepEqual(bound?.outcomes,['o1','o2']);
  assert.equal(bound?.market.chain.market,m.chain.market);
  assert.equal(await h.lifecycle.binding('b1','missing'),null);
}));

test('resolve after closeMs is sent once and a 409 alerts',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.created('win');
  Object.assign(m,{pools:[300_000n,200_000n],total:500_000n});
  await h.setPhase('win','resolved','o2');
  later(h);
  assert.equal(await h.cycle('win'),'submitted','locks first (no-op on Byte)');
  assert.equal(h.fixture.state.calls.filter(call=>call.endsWith('/resolve')).length,0,'not before closeMs');
  h.clock.now=m.closeMs;
  assert.equal(await h.cycle('win'),'submitted');
  assert.equal(h.fixture.state.calls.filter(call=>call===`POST /api/partner/markets/${m.id}/resolve`).length,1);
  assert.equal(m.status,'resolved');
  assert.equal(m.winner,1);
  assert.equal(await h.cycle('win'),'settled');
  assert.deepEqual(h.settled,['win:resolved']);
  assert.equal(h.fixture.state.calls.filter(call=>call.endsWith('/resolve')).length,1);

  const c=await h.created('clash');
  Object.assign(c,{pools:[300_000n,200_000n],total:500_000n});
  await h.setPhase('clash','resolved','o1');
  h.clock.now=c.closeMs+4_000;
  h.fixture.state.failNext={resolve:409};
  await assert.rejects(h.cycle('clash'),(error:Error&{status?:number})=>error.status===409);
  assert.deepEqual(h.alerts,[{event:'resolve_conflict',broadcaster:'b1',prediction:'clash'}]);
}));

test('invalidate (canceled, empty, one side, timeout)',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const canceled=await h.created('canceled');
  await h.setPhase('canceled','canceled');
  const empty=await h.created('empty',{closeIn:120_000});
  const oneSide=await h.created('one-side',{closeIn:120_000});
  Object.assign(oneSide,{pools:[300_000n,0n],total:300_000n});
  const timeout=await h.created('timeout',{closeIn:120_000,timeoutIn:180_000});
  Object.assign(timeout,{pools:[300_000n,200_000n],total:500_000n});
  await h.setPhase('timeout','locked');

  later(h);
  assert.equal(await h.cycle('canceled'),'submitted');
  h.clock.now=empty.closeMs;
  assert.equal(await h.cycle('empty'),'submitted');
  later(h);
  assert.equal(await h.cycle('one-side'),'submitted');
  h.clock.now=new Date((await h.row('timeout')).timeout_at).getTime();
  assert.equal(await h.cycle('timeout'),'submitted');

  for(const m of [canceled,empty,oneSide,timeout]){
    assert.equal(m.status,'invalid',m.id);
    assert.equal(m.invalidReason,'plot_canceled');
    assert.equal(h.fixture.state.calls.filter(call=>call===`POST /api/partner/markets/${m.id}/invalidate`).length,1);
  }
  later(h);
  for(const prediction of ['canceled','empty','one-side','timeout'])assert.equal(await h.cycle(prediction),'settled');
  assert.equal(h.fixture.state.calls.filter(call=>call.endsWith('/invalidate')).length,4);
}));

test('lock is a no-op on Byte',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.created('lock');
  m.closeMs=h.clock.now+60_000;
  await h.setPhase('lock','locked');
  const before=h.fixture.state.calls.length;
  later(h);
  assert.equal(await h.cycle('lock'),'submitted');
  assert.ok(await h.command('lock','lock'));
  assert.equal(await h.lifecycle.lock('b1','lock'),undefined);
  assert.deepEqual(h.fixture.state.calls.slice(before),[`GET /api/partner/markets/${m.id}`]);
}));
