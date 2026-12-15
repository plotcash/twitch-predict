import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Database} from '../src/cloud/database.js';
import type {MarketView} from '../src/markets/provider.js';
import {chatMarkets,readMarkets} from '../src/markets/read.js';
import {MarketProviders} from '../src/markets/registry.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const HOUR=3_600_000,DAY=24*HOUR;
/** A provider that fails the test if the read path ever asks it for chain data. */
function offline(id='solana-devnet'){
  const calls:string[]=[];
  const provider=fixtureProvider({config:{id,network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana'},
    marketView:async()=>{calls.push('marketView');throw new Error('network read');},
    marketViews:async()=>{calls.push('marketViews');throw new Error('network read');}});
  return {provider,calls};
}
const view=(chainStatus:string,stakes=['5','3'],ids=['o1','o2']):MarketView=>({chainStatus,options:ids.map((id,optionIndex)=>({id,optionIndex,stake:stakes[optionIndex]})),streamerBps:100,treasuryBps:200,streamerFee:null,treasuryFee:null});
type Seed={broadcaster?:string;provider?:string;closesAt?:Date;settled?:boolean;createdAt?:Date|null;title?:string|null};
const insert=(database:Database,prediction:string,o:Seed={})=>{
  const closes=o.closesAt??new Date(Date.now()+10*60_000);
  return database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,chain_settled_at,created_at,title,outcome_labels)
    VALUES($1,$2,$3,'wallet','["o1","o2"]',$4,$5,$6,$7,$8,$9,'{"o1":"Yes","o2":"No"}'::jsonb)`,
  [database.namespace,o.broadcaster??'123',prediction,closes,new Date(closes.getTime()+HOUR),o.provider??'solana-devnet',o.settled?new Date():null,o.createdAt===undefined?new Date():o.createdAt,o.title===undefined?'Who wins?':o.title]);
};
const photo=(database:Database,prediction:string,value:MarketView|null,o:{broadcaster?:string;observedAt?:Date}={})=>database.query(
  'INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,observed_at) VALUES($1,$2,$3,$4,$5)',
  [database.namespace,o.broadcaster??'123',prediction,value===null?null:JSON.stringify(value),o.observedAt??new Date()]);

test('readMarkets answers from the stored view and never calls a provider',sqlOptions,()=>withDatabase(async database=>{
  const {provider,calls}=offline();
  await insert(database,'plot-live');await photo(database,'plot-live',view('open',['5','3']));
  const [market]=await readMarkets(database,new MarketProviders(provider));
  assert.deepEqual(calls,[]);
  assert.equal(market.chainStatus,'open');
  assert.deepEqual(market.options,[{id:'o1',label:'Yes',stake:'5',optionIndex:0},{id:'o2',label:'No',stake:'3',optionIndex:1}]);
  assert.deepEqual([market.streamerBps,market.treasuryBps,market.streamerFee,market.treasuryFee,market.venue,market.incentives],[100,200,null,null,null,null]);
  assert.equal(market.asset?.symbol,'PLOT');
}));

test('feed window: every live market and the settled ones of the last 2 h, newest first, at most 100',sqlOptions,()=>withDatabase(async database=>{
  const {provider}=offline(),providers=new MarketProviders(provider),now=Date.now();
  await insert(database,'plot-old-live',{closesAt:new Date(now+HOUR),createdAt:new Date(now-4*DAY)});await photo(database,'plot-old-live',view('open'));
  await insert(database,'plot-recent',{closesAt:new Date(now-HOUR),settled:true,createdAt:new Date(now-2*HOUR)});await photo(database,'plot-recent',view('canceled'));
  await insert(database,'plot-stale',{closesAt:new Date(now-3*HOUR),settled:true,createdAt:new Date(now-4*HOUR)});await photo(database,'plot-stale',view('canceled'));
  assert.deepEqual((await readMarkets(database,providers)).map(m=>m.predictionId),['plot-recent','plot-old-live']);
  assert.deepEqual((await readMarkets(database,providers,{kind:'feed'})).map(m=>m.predictionId),['plot-recent','plot-old-live']);
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,created_at)
    SELECT $1,'123','plot-n'||i,'wallet','["o1","o2"]',now()+interval '1 hour',now()+interval '2 hours',now()-i*interval '1 second' FROM generate_series(1,100) i`,[database.namespace]);
  await database.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) SELECT $1,'123','plot-n'||i,$2 FROM generate_series(1,100) i`,[database.namespace,JSON.stringify(view('open'))]);
  const feed=await readMarkets(database,providers);
  assert.equal(feed.length,100);
  assert.deepEqual(feed.slice(0,3).map(m=>m.predictionId),['plot-n1','plot-n2','plot-n3']);
  assert.ok(!feed.some(m=>m.predictionId==='plot-stale'));
}));

test('public lists leave out markets past their timeout until they are terminal, and ids still finds them',sqlOptions,()=>withDatabase(async database=>{
  const {provider}=offline(),providers=new MarketProviders(provider),now=Date.now();
  await insert(database,'plot-live',{closesAt:new Date(now+HOUR)});await photo(database,'plot-live',view('open'));
  await insert(database,'plot-locked',{closesAt:new Date(now-30*60_000)});await photo(database,'plot-locked',view('locked'));
  await insert(database,'plot-expired',{closesAt:new Date(now-90*60_000)});await photo(database,'plot-expired',view('open'));
  await insert(database,'plot-settled-open',{closesAt:new Date(now-HOUR),settled:true});await photo(database,'plot-settled-open',view('open'));
  await insert(database,'plot-settled',{closesAt:new Date(now-HOUR),settled:true});await photo(database,'plot-settled',view('canceled'));
  await insert(database,'plot-unlinked',{closesAt:new Date(now-90*60_000)});
  const feed=(await readMarkets(database,providers)).map(m=>m.predictionId).sort();
  assert.deepEqual(feed,['plot-live','plot-locked','plot-settled']);
  // The channel console still shows an unlinked expired market as not created, not an expired zombie with an open view.
  const channel=(await readMarkets(database,providers,{kind:'broadcaster',id:'123'})).map(m=>m.predictionId).sort();
  assert.deepEqual(channel,['plot-live','plot-locked','plot-settled','plot-unlinked']);
  const ids=await readMarkets(database,providers,{kind:'ids',ids:[{broadcaster:'123',prediction:'plot-expired'}]});
  assert.deepEqual(ids.map(m=>[m.predictionId,m.twitchStatus]),[['plot-expired','open']]);
  // Reading again leaves the feed as it was; once the worker settles the expired market it shows as a recent result.
  assert.deepEqual((await readMarkets(database,providers)).map(m=>m.predictionId).sort(),feed);
  await database.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now(),phase='canceled' WHERE namespace=$1 AND prediction='plot-expired'",[database.namespace]);
  await database.query("UPDATE plot_private.plot_market_views SET view=$2::jsonb WHERE namespace=$1 AND broadcaster='123' AND prediction='plot-expired'",[database.namespace,JSON.stringify(view('canceled'))]);
  assert.ok((await readMarkets(database,providers)).some(m=>m.predictionId==='plot-expired'));
}));

test('a live market stays in the feed behind more than 100 newer settled ones, in the usual order',sqlOptions,()=>withDatabase(async database=>{
  const {provider}=offline(),providers=new MarketProviders(provider);
  await insert(database,'plot-live',{createdAt:new Date(Date.now()-HOUR)});await photo(database,'plot-live',view('open'));
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,chain_settled_at,created_at)
    SELECT $1,'123','plot-s'||i,'wallet','["o1","o2"]',now()-interval '30 minutes',now()+interval '30 minutes',now(),now()-i*interval '1 second' FROM generate_series(1,101) i`,[database.namespace]);
  await database.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) SELECT $1,'123','plot-s'||i,$2 FROM generate_series(1,101) i`,[database.namespace,JSON.stringify(view('canceled'))]);
  const feed=await readMarkets(database,providers);
  assert.equal(feed.length,100);
  assert.deepEqual(feed.slice(0,2).map(m=>m.predictionId),['plot-s1','plot-s2']);
  assert.equal(feed.at(-1)?.predictionId,'plot-live','newest first: the older live market goes last');
}));

test('unlinked markets do not take feed slots',sqlOptions,()=>withDatabase(async database=>{
  const {provider}=offline(),providers=new MarketProviders(provider);
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,created_at)
    SELECT $1,'123','plot-v'||i,'wallet','["o1","o2"]',now()+interval '1 hour',now()+interval '2 hours',now()-(i+10)*interval '1 minute' FROM generate_series(1,100) i`,[database.namespace]);
  await database.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) SELECT $1,'123','plot-v'||i,$2 FROM generate_series(1,100) i`,[database.namespace,JSON.stringify(view('open'))]);
  for(let i=1;i<=5;i++)await insert(database,`plot-u${i}`,{createdAt:new Date(Date.now()-i*1000)});
  const feed=await readMarkets(database,providers);
  assert.equal(feed.length,100);
  assert.ok(feed.every(m=>m.predictionId.startsWith('plot-v')&&m.chainStatus==='open'));
}));

test('scopes: ids returns old markets outside the window, broadcaster keeps its filter',sqlOptions,()=>withDatabase(async database=>{
  const {provider,calls}=offline(),providers=new MarketProviders(provider),now=Date.now();
  await insert(database,'plot-stale',{closesAt:new Date(now-3*DAY),settled:true});await photo(database,'plot-stale',view('canceled'));
  await insert(database,'plot-live');
  await insert(database,'helix-live');
  await insert(database,'plot-other',{broadcaster:'456'});
  const ids=await readMarkets(database,providers,{kind:'ids',ids:[{broadcaster:'123',prediction:'plot-stale'},{broadcaster:'456',prediction:'plot-other'},{broadcaster:'123',prediction:'missing'}]});
  assert.deepEqual(ids.map(m=>[m.id,m.chainStatus]).sort(),[['123:plot-stale','canceled'],['456:plot-other',null]]);
  const channel=await readMarkets(database,providers,{kind:'broadcaster',id:'123'});
  assert.deepEqual(channel.map(m=>m.predictionId).sort(),['plot-live','plot-stale']);
  assert.deepEqual(calls,[]);
}));

test('a view whose options differ from the market, no view, or a retired provider leave every chain field null',sqlOptions,()=>withDatabase(async database=>{
  const {provider}=offline(),providers=new MarketProviders(provider);
  await insert(database,'plot-mismatch');await photo(database,'plot-mismatch',view('open',['5','3'],['o1','o3']));
  await insert(database,'plot-short');await photo(database,'plot-short',{...view('open'),options:[{id:'o1',optionIndex:0,stake:'5'}]});
  await insert(database,'plot-invalid');await photo(database,'plot-invalid',null);
  await insert(database,'plot-new');
  await insert(database,'plot-retired',{provider:'retired-provider'});await photo(database,'plot-retired',view('open'));
  // The feed lists only markets with a stored view, so the channel scope shows the ones without it.
  const list=await readMarkets(database,providers,{kind:'broadcaster',id:'123'}),byId=(id:string)=>list.find(m=>m.predictionId===id)!;
  for(const id of ['plot-mismatch','plot-short','plot-invalid','plot-new','plot-retired']){
    const m=byId(id);
    assert.deepEqual([m.chainStatus,m.streamerBps,m.treasuryBps,m.streamerFee,m.treasuryFee,m.venue,m.incentives],[null,null,null,null,null,null,null],id);
    assert.deepEqual(m.options.map(o=>[o.stake,o.optionIndex]),[[null,null],[null,null]],id);
  }
  assert.equal(byId('plot-retired').asset,null);
  assert.equal(byId('plot-new').asset?.symbol,'PLOT');
}));

test('an old view is served as it is (no age limit)',sqlOptions,()=>withDatabase(async database=>{
  const {provider}=offline();
  await insert(database,'plot-a');await photo(database,'plot-a',view('open',['9','1']),{observedAt:new Date(Date.now()-DAY)});
  const [market]=await readMarkets(database,new MarketProviders(provider));
  assert.equal(market.chainStatus,'open');
  assert.deepEqual(market.options.map(o=>o.stake),['9','1']);
}));

test('chatMarkets: open on chain and not closed yet, without the network',sqlOptions,()=>withDatabase(async database=>{
  const {provider,calls}=offline(),providers=new MarketProviders(provider),now=Date.now();
  await insert(database,'plot-open',{title:null});await photo(database,'plot-open',view('open'));
  await insert(database,'plot-titled');await photo(database,'plot-titled',view('open'));
  await insert(database,'plot-closed',{closesAt:new Date(now-60_000)});await photo(database,'plot-closed',view('open'));
  await insert(database,'plot-locked');await photo(database,'plot-locked',view('locked'));
  await insert(database,'plot-unknown');
  await insert(database,'plot-elsewhere',{broadcaster:'456'});await photo(database,'plot-elsewhere',view('open'),{broadcaster:'456'});
  assert.deepEqual((await chatMarkets(database,providers,'123')).sort((a,b)=>a.id.localeCompare(b.id)),[{id:'123:plot-open',title:'Prediction'},{id:'123:plot-titled',title:'Who wins?'}]);
  assert.deepEqual(await chatMarkets(database,providers,'123',now+DAY),[]);
  assert.deepEqual(calls,[]);
}));
