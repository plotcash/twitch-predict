import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import type {Database} from '../src/cloud/database.js';
import {payFinishedMarkets,reconcileTwitchMarket,reconcileTwitchMarkets,sweepNeverCreatedMarkets,type MarketSettled,type ReconciledPlotMarketChain} from '../src/cloud/plot/twitch.js';
import {ProviderError,type MarketView} from '../src/markets/provider.js';
import {readMarkets} from '../src/markets/read.js';
import {MarketProviders} from '../src/markets/registry.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const HOUR=3_600_000;
type Seed={closesIn?:number;providerMarketId?:string|null;phase?:string;providerId?:string};
/** A market row like the ones Byte leaves behind when its create never lands: no provider_market_id, no stored view. */
const insert=(database:Database,prediction:string,o:Seed={})=>{
  const closes=new Date(Date.now()+(o.closesIn??-3*HOUR));
  return database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,provider_market_id,phase,title,outcome_labels)
    VALUES($1,'123',$2,'wallet','["o1","o2"]',$3,$4,$5,$6,$7,'Who wins?','{"o1":"Yes","o2":"No"}'::jsonb)`,
  [database.namespace,prediction,closes,new Date(closes.getTime()+HOUR),o.providerId??'byte-usdc-devnet',o.providerMarketId??null,o.phase??'open']);
};
const row=async(database:Database,prediction:string)=>(await database.query('SELECT phase,chain_settled_at,payouts_settled_at,provider_market_id FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[database.namespace,'123',prediction])).rows[0];
const view=(chainStatus:string):MarketView=>({chainStatus,options:['o1','o2'].map((id,optionIndex)=>({id,optionIndex,stake:'5'})),streamerBps:100,treasuryBps:200,streamerFee:null,treasuryFee:null});
const unregistered=()=>{throw new ProviderError('Market provider unavailable',503);};
const collect=()=>{const settled:string[]=[];return {settled,onSettled:((m,result)=>settled.push(`${m.prediction}:${result}`)) as MarketSettled};};
/** A provider that never created the market: exists() is false, and nothing else may be asked of it. */
const neverCreated=():ReconciledPlotMarketChain=>({
  exists:async()=>false,create:async()=>{throw new Error('create must not be sent');},read:async()=>{throw new Error('read must not be asked');},
  lock:async()=>{},resolve:async()=>{},cancel:async()=>{},
});

test('an unregistered provider without provider_market_id ends canceled past close+60 s',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await insert(database,'expired');
  await insert(database,'within-margin',{closesIn:-30_000});
  await insert(database,'linked',{providerMarketId:'pm_x'});
  // The unregistered provider keeps failing for the other two: the cycle reports it, and still settles the expired one.
  await assert.rejects(()=>reconcileTwitchMarkets(database.pool,database.namespace,unregistered,Date.now(),undefined,onSettled),{status:503});
  const expired=await row(database,'expired');
  assert.equal(expired.phase,'canceled');
  assert.ok(expired.chain_settled_at&&expired.payouts_settled_at);
  assert.deepEqual(settled,['expired:never_created']);
  // Nothing else changes, and a second cycle does not tell it again.
  for(const prediction of ['within-margin','linked']){
    const unchanged=await row(database,prediction);
    assert.equal(unchanged.phase,'open');
    assert.equal(unchanged.chain_settled_at,null);
  }
  await assert.rejects(()=>reconcileTwitchMarkets(database.pool,database.namespace,unregistered,Date.now(),undefined,onSettled),{status:503});
  assert.deepEqual(settled,['expired:never_created']);
}));

test('exists()=false past close+60 s ends canceled, settled and paid, once',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await insert(database,'expired');
  await insert(database,'resolved-before',{phase:'resolved'});
  const run=async(prediction:string)=>{
    const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[database.namespace,'123',prediction]);
    return reconcileTwitchMarket(database.pool,database.namespace,neverCreated(),rows[0] as Parameters<typeof reconcileTwitchMarket>[3],Date.now(),onSettled);
  };
  assert.equal(await run('expired'),'settled');
  const expired=await row(database,'expired');
  assert.equal(expired.phase,'canceled');
  assert.ok(expired.chain_settled_at&&expired.payouts_settled_at);
  // A market already resolved keeps its phase.
  assert.equal(await run('resolved-before'),'settled');
  const resolved=await row(database,'resolved-before');
  assert.equal(resolved.phase,'resolved');
  assert.ok(resolved.chain_settled_at&&resolved.payouts_settled_at);
  assert.deepEqual(settled,['expired:never_created','resolved-before:never_created']);
  // The same row again emits nothing and reports that it wrote nothing.
  assert.equal(await run('expired'),'waiting');
  assert.deepEqual(settled,['expired:never_created','resolved-before:never_created']);
  // Neither the reconciler nor the payout reads them any more.
  let reads=0;
  const counting=(): ReconciledPlotMarketChain=>({...neverCreated(),payOut:async()=>{reads++;throw new Error('payOut must not be called');}});
  await payFinishedMarkets(database.pool,database.namespace,counting);
  await reconcileTwitchMarkets(database.pool,database.namespace,()=>{reads++;return neverCreated();});
  assert.equal(reads,0);
}));

test('the feed leaves out a market without a stored view',sqlOptions,()=>withDatabase(async database=>{
  const providers=new MarketProviders(fixtureProvider({config:{id:'byte-usdc-devnet',network:'devnet',asset:{id:'usdc',symbol:'USDC',decimals:6},execution:'server'}}));
  await insert(database,'plot-linked',{closesIn:10*60_000});
  await database.query('INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,observed_at) VALUES($1,$2,$3,$4,now())',[database.namespace,'123','plot-linked',JSON.stringify(view('open'))]);
  await insert(database,'plot-fresh',{closesIn:10*60_000});
  await insert(database,'plot-expired');
  // A real ambiguous create leaves provider_market_id empty and keeps the request id in the create command.
  await insert(database,'plot-ambiguous',{closesIn:10*60_000});
  await database.query(`INSERT INTO plot_private.plot_chain_commands(namespace,broadcaster,prediction,operation,decision,signature) VALUES($1,'123','plot-ambiguous','create','create','ambiguous:req_x')`,[database.namespace]);
  const feed=await readMarkets(database,providers);
  assert.deepEqual(feed.map(m=>m.predictionId),['plot-linked']);
}));

test('broadcaster and ids scopes show the real status',sqlOptions,()=>withDatabase(async database=>{
  const providers=new MarketProviders(fixtureProvider({config:{id:'byte-usdc-devnet',network:'devnet',asset:{id:'usdc',symbol:'USDC',decimals:6},execution:'server'}}));
  await insert(database,'plot-fresh',{closesIn:10*60_000});
  await insert(database,'plot-expired');
  const ids={kind:'ids' as const,ids:[{broadcaster:'123',prediction:'plot-fresh'},{broadcaster:'123',prediction:'plot-expired'}]};
  const shape=(markets:Awaited<ReturnType<typeof readMarkets>>)=>Object.fromEntries(markets.map(m=>[m.predictionId,[m.twitchStatus,m.chainStatus,m.venue]]));
  const before={'plot-fresh':['open',null,null],'plot-expired':['open',null,null]};
  assert.deepEqual(shape(await readMarkets(database,providers,{kind:'broadcaster',id:'123'})),before);
  assert.deepEqual(shape(await readMarkets(database,providers,ids)),before);
  await assert.rejects(()=>reconcileTwitchMarkets(database.pool,database.namespace,unregistered),{status:503});
  const after={'plot-fresh':['open',null,null],'plot-expired':['canceled',null,null]};
  assert.deepEqual(shape(await readMarkets(database,providers,{kind:'broadcaster',id:'123'})),after);
  assert.deepEqual(shape(await readMarkets(database,providers,ids)),after);
}));

test('the sweep ends every never-created market past close+60 s while a non-Solana market hangs the reconcile cycle',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  for(let i=0;i<52;i++)await insert(database,`stale-${i}`,{closesIn:-(HOUR+i*60_000)});
  await insert(database,'within-margin',{closesIn:-30_000});
  await insert(database,'linked',{providerMarketId:'pm_x',closesIn:-5*HOUR});
  await insert(database,'plot-hanging',{providerId:'slow-provider',closesIn:-6*HOUR});
  await insert(database,'plot-unregistered',{providerId:'retired',closesIn:-HOUR});
  const hanging:ReconciledPlotMarketChain={...neverCreated(),exists:()=>new Promise<boolean>(()=>{})};
  const chain=(id:string)=>id==='slow-provider'?hanging:id==='byte-usdc-devnet'?neverCreated():unregistered();
  // The oldest market (a non-Solana provider) never answers: the reconcile cycle would wait on it forever, the sweep gives up on it after its timeout.
  await assert.rejects(()=>sweepNeverCreatedMarkets(database.pool,database.namespace,chain,Date.now(),undefined,onSettled,50),/timed out/);
  for(let i=0;i<52;i++){
    const stale=await row(database,`stale-${i}`);
    assert.equal(stale.phase,'canceled');
    assert.ok(stale.chain_settled_at&&stale.payouts_settled_at);
  }
  assert.equal((await row(database,'plot-unregistered')).phase,'canceled');
  for(const prediction of ['within-margin','linked','plot-hanging']){
    const unchanged=await row(database,prediction);
    assert.equal(unchanged.phase,'open');
    assert.equal(unchanged.chain_settled_at,null);
  }
  assert.equal(settled.length,53);
  // A second sweep tells nobody again.
  await assert.rejects(()=>sweepNeverCreatedMarkets(database.pool,database.namespace,chain,Date.now(),undefined,onSettled,50),/timed out/);
  assert.equal(settled.length,53);
}));

test('the sweep makes no read for an expired Solana market and still ends the Byte ones',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await insert(database,'solana-expired',{providerId:'solana-devnet',closesIn:-6*HOUR});
  await insert(database,'byte-expired',{closesIn:-HOUR});
  const calls:string[]=[];
  const spy:ReconciledPlotMarketChain={...neverCreated(),exists:async()=>{calls.push('exists');throw new Error('RPC read');},read:async()=>{calls.push('read');throw new Error('RPC read');}};
  const chain=(id:string)=>id==='solana-devnet'?spy:neverCreated();
  await sweepNeverCreatedMarkets(database.pool,database.namespace,chain,Date.now(),undefined,onSettled);
  assert.deepEqual(calls,[]);
  const solana=await row(database,'solana-expired');
  assert.equal(solana.phase,'open');
  assert.equal(solana.chain_settled_at,null);
  assert.equal((await row(database,'byte-expired')).phase,'canceled');
  assert.deepEqual(settled,['byte-expired:never_created']);
}));

test('reconcileTwitchMarket reports settled only when it wrote the row',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  const load=async(prediction:string)=>(await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[database.namespace,'123',prediction])).rows[0] as Parameters<typeof reconcileTwitchMarket>[3];
  const reconcile=(chain:ReconciledPlotMarketChain,m:Parameters<typeof reconcileTwitchMarket>[3])=>reconcileTwitchMarket(database.pool,database.namespace,chain,m,Date.now(),onSettled);
  // Never created: a second pass over the same stale row writes nothing.
  await insert(database,'never');
  const never=await load('never');
  assert.equal(await reconcile(neverCreated(),never),'settled');
  assert.equal(await reconcile(neverCreated(),never),'waiting');
  // Never created, but linked to its provider after the row was read.
  await insert(database,'raced');
  const raced=await load('raced');
  await database.query("UPDATE plot_private.plot_twitch_markets SET provider_market_id='pm_late' WHERE namespace=$1 AND prediction='raced'",[database.namespace]);
  assert.equal(await reconcile(neverCreated(),raced),'waiting');
  assert.equal((await row(database,'raced')).chain_settled_at,null);
  // Resolved and canceled on-chain: the same.
  for(const phase of ['resolved','canceled'] as const){
    await insert(database,`chain-${phase}`,{providerMarketId:`pm_${phase}`,closesIn:-HOUR});
    const m=await load(`chain-${phase}`);
    const chain:ReconciledPlotMarketChain={...neverCreated(),exists:async()=>true,read:async()=>({phase})};
    assert.equal(await reconcile(chain,m),'settled');
    assert.equal(await reconcile(chain,m),'waiting');
  }
  assert.deepEqual(settled,['never:never_created','chain-resolved:resolved','chain-canceled:canceled']);
}));

test('a market linked to its provider just before the sweep keeps living',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await insert(database,'racing');
  const linking:ReconciledPlotMarketChain={...neverCreated(),exists:async()=>{
    await database.query("UPDATE plot_private.plot_twitch_markets SET provider_market_id='pm_late' WHERE namespace=$1 AND prediction='racing'",[database.namespace]);
    return false;
  }};
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>linking,Date.now(),undefined,onSettled);
  const racing=await row(database,'racing');
  assert.equal(racing.phase,'open');
  assert.equal(racing.chain_settled_at,null);
  assert.deepEqual(settled,[]);
}));

test('the channel list keeps the markets open for bets when 100 or more expired ones are still unsettled',sqlOptions,()=>withDatabase(async database=>{
  const providers=new MarketProviders(fixtureProvider({config:{id:'byte-usdc-devnet',network:'devnet',asset:{id:'usdc',symbol:'USDC',decimals:6},execution:'server'}}));
  for(let i=0;i<105;i++)await insert(database,`plot-stale-${i}`,{closesIn:-HOUR});
  await insert(database,'plot-fresh',{closesIn:10*60_000});
  await database.query("UPDATE plot_private.plot_twitch_markets SET created_at=now()-interval '1 day' WHERE namespace=$1 AND prediction<>'plot-fresh'",[database.namespace]);
  await database.query("UPDATE plot_private.plot_twitch_markets SET created_at=now()-interval '2 days' WHERE namespace=$1 AND prediction='plot-fresh'",[database.namespace]);
  const markets=await readMarkets(database,providers,{kind:'broadcaster',id:'123'});
  assert.equal(markets.length,100);
  assert.ok(markets.some(m=>m.predictionId==='plot-fresh'));
}));

/** What the release before #136 left behind: settled and paid as never created, still open, with a stored view that is final and empty. */
const legacy=async(database:Database,prediction:string,o:Seed&{view?:MarketView|null;settled?:boolean}={})=>{
  await insert(database,prediction,o);
  if(o.settled!==false)await database.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=closes_at+interval '65 seconds',payouts_settled_at=closes_at+interval '65 seconds' WHERE namespace=$1 AND prediction=$2",[database.namespace,prediction]);
  await database.query('INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,final) VALUES($1,$2,$3,$4,true)',[database.namespace,'123',prediction,o.view===undefined?null:o.view?JSON.stringify(o.view):null]);
};

test('the sweep ends a settled-but-open market as canceled without rewriting its settled timestamps or telling anyone',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await legacy(database,'legacy-open');
  await legacy(database,'legacy-locked',{phase:'locked'});
  // Solana is the reconcile cycle's, not the sweep's: it stays as it is here even with an empty final view.
  await legacy(database,'legacy-solana',{providerId:'solana-devnet'});
  // A settled market with a real view exists on the provider (Solana never stores provider_market_id): it is not touched.
  await legacy(database,'solana-real',{providerId:'solana-devnet',view:view('open')});
  await legacy(database,'linked',{providerMarketId:'pm_linked'});
  await legacy(database,'recent',{closesIn:-30_000});
  const before=await row(database,'legacy-open');
  assert.equal(before.phase,'open');
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>neverCreated(),Date.now(),undefined,onSettled);
  for(const prediction of ['legacy-open','legacy-locked']){
    const fixed=await row(database,prediction);
    assert.equal(fixed.phase,'canceled');
    assert.ok(fixed.chain_settled_at&&fixed.payouts_settled_at);
  }
  const after=await row(database,'legacy-open');
  assert.equal(String(after.chain_settled_at),String(before.chain_settled_at));
  assert.equal(String(after.payouts_settled_at),String(before.payouts_settled_at));
  for(const prediction of ['legacy-solana','solana-real','linked','recent'])assert.equal((await row(database,prediction)).phase,'open');
  assert.deepEqual(settled,[]);
}));

test('the sweep leaves a settled-but-open market alone while the provider still has it, and asks again only after a while',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await legacy(database,'exists');
  let calls=0;const present:ReconciledPlotMarketChain={...neverCreated(),exists:async()=>{calls++;return true;}};
  const now=Date.now();
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>present,now,undefined,onSettled);
  assert.equal((await row(database,'exists')).phase,'open');
  assert.equal(calls,1,'the guard really asked the provider');
  assert.deepEqual(settled,[]);
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>present,now,undefined,onSettled);
  assert.equal(calls,1,'a legacy row the provider still has is not re-asked every cycle');
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>present,now+6*60_000,undefined,onSettled);
  assert.equal(calls,2,'it is asked again after the recheck window');
}));

test('the sweep checks newly expired markets before a settled legacy row the provider still has',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await legacy(database,'present',{closesIn:-10*HOUR});
  await insert(database,'expired',{closesIn:-HOUR});
  const asked:string[]=[];
  const chain:ReconciledPlotMarketChain={...neverCreated(),exists:async(_b,prediction)=>{asked.push(prediction);return prediction!=='expired';}};
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>chain,Date.now(),undefined,onSettled);
  assert.deepEqual(asked,['expired','present']);
  assert.equal((await row(database,'expired')).phase,'canceled');
  assert.equal((await row(database,'present')).phase,'open');
  assert.deepEqual(settled,['expired:never_created']);
}));

test('the sweep ends a settled-but-open Byte market whose provider_market_id is not a pm_ id',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await legacy(database,'invalid-pm',{providerMarketId:'void'});
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>neverCreated(),Date.now(),undefined,onSettled);
  const fixed=await row(database,'invalid-pm');
  assert.equal(fixed.phase,'canceled');
  assert.ok(fixed.chain_settled_at&&fixed.payouts_settled_at);
  assert.deepEqual(settled,[]);
}));

test('a settled market whose final chain view ended resolved or canceled syncs its phase',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await legacy(database,'chain-resolved',{view:view('resolved')});
  await legacy(database,'chain-canceled',{view:view('canceled')});
  await legacy(database,'resolved-then-canceled',{phase:'resolved',view:view('canceled')});
  await legacy(database,'canceled-then-resolved',{phase:'canceled',view:view('resolved')});
  await sweepNeverCreatedMarkets(database.pool,database.namespace,()=>neverCreated(),Date.now(),undefined,onSettled);
  const resolved=await row(database,'chain-resolved');
  assert.equal(resolved.phase,'resolved');
  const canceled=await row(database,'chain-canceled');
  assert.equal(canceled.phase,'canceled');
  const overridden=(await database.query("SELECT phase,winner,source FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='resolved-then-canceled'",[database.namespace])).rows[0];
  assert.deepEqual(overridden,{phase:'canceled',winner:null,source:'chain'});
  assert.equal((await row(database,'canceled-then-resolved')).phase,'resolved');
  assert.deepEqual(settled,[]);
}));

test('a market canceled on-chain ends settled and canceled in one write',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await insert(database,'on-chain-canceled',{providerMarketId:'pm_c',closesIn:-HOUR});
  const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,'on-chain-canceled']);
  const chain:ReconciledPlotMarketChain={...neverCreated(),exists:async()=>true,read:async()=>({phase:'canceled'})};
  assert.equal(await reconcileTwitchMarket(database.pool,database.namespace,chain,rows[0] as Parameters<typeof reconcileTwitchMarket>[3],Date.now(),onSettled),'settled');
  const ended=await database.query("SELECT phase,source,winner,chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='on-chain-canceled'",[database.namespace]);
  assert.equal(ended.rows[0].phase,'canceled');
  assert.equal(ended.rows[0].source,'chain');
  assert.equal(ended.rows[0].winner,null);
  assert.ok(ended.rows[0].chain_settled_at);
  assert.deepEqual(settled,['on-chain-canceled:canceled']);
}));

test('a resolved market the chain cancels ends canceled with the chain source and no winner',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await insert(database,'resolved-canceled',{providerMarketId:'pm_rc',closesIn:-HOUR,phase:'resolved'});
  await database.query("UPDATE plot_private.plot_twitch_markets SET winner='o1' WHERE namespace=$1 AND prediction='resolved-canceled'",[database.namespace]);
  const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,'resolved-canceled']);
  const chain:ReconciledPlotMarketChain={...neverCreated(),exists:async()=>true,read:async()=>({phase:'canceled'})};
  assert.equal(await reconcileTwitchMarket(database.pool,database.namespace,chain,rows[0] as Parameters<typeof reconcileTwitchMarket>[3],Date.now(),onSettled),'settled');
  const ended=await database.query("SELECT phase,source,winner,chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='resolved-canceled'",[database.namespace]);
  assert.equal(ended.rows[0].phase,'canceled');
  assert.equal(ended.rows[0].source,'chain');
  assert.equal(ended.rows[0].winner,null);
  assert.ok(ended.rows[0].chain_settled_at);
  assert.deepEqual(settled,['resolved-canceled:canceled']);
}));

test('a market open in the database that the chain resolved ends resolved with the chain winner in one write',sqlOptions,()=>withDatabase(async database=>{
  const {settled,onSettled}=collect();
  await insert(database,'chain-resolved-open',{providerMarketId:'pm_ro',closesIn:-HOUR});
  const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,'chain-resolved-open']);
  const chain:ReconciledPlotMarketChain={...neverCreated(),exists:async()=>true,read:async()=>({phase:'resolved',winner:'o2'})};
  assert.equal(await reconcileTwitchMarket(database.pool,database.namespace,chain,rows[0] as Parameters<typeof reconcileTwitchMarket>[3],Date.now(),onSettled),'settled');
  const ended=await database.query("SELECT phase,source,winner,chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='chain-resolved-open'",[database.namespace]);
  assert.equal(ended.rows[0].phase,'resolved');
  assert.equal(ended.rows[0].source,'chain');
  assert.equal(ended.rows[0].winner,'o2');
  assert.ok(ended.rows[0].chain_settled_at);
  assert.deepEqual(settled,['chain-resolved-open:resolved']);
}));

test('migration 030 cancels settled-but-open markets with an empty final view, and only those, idempotently',sqlOptions,()=>withDatabase(async database=>{
  await legacy(database,'byte-legacy');
  await legacy(database,'solana-legacy',{providerId:'solana-devnet',phase:'locked'});
  await legacy(database,'solana-real',{providerId:'solana-devnet',view:view('resolved')});
  await legacy(database,'linked',{providerMarketId:'pm_linked'});
  await legacy(database,'unsettled',{settled:false});
  await insert(database,'no-view');
  await database.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now() WHERE namespace=$1 AND prediction='no-view'",[database.namespace]);
  const migration=readFileSync('migrations/030-settled-open-markets.sql','utf8');
  await database.query(migration);
  await database.query(migration);
  assert.equal((await row(database,'byte-legacy')).phase,'canceled');
  assert.equal((await row(database,'solana-legacy')).phase,'canceled');
  for(const prediction of ['solana-real','linked','unsettled','no-view'])assert.equal((await row(database,prediction)).phase,'open');
  const kept=await row(database,'byte-legacy');
  assert.ok(kept.chain_settled_at&&kept.payouts_settled_at);
}));

test('migration 034 cleans stale unsent commands, desynced phases, invalid Byte links, expired unlinked Byte markets and payout backoff, idempotently',sqlOptions,()=>withDatabase(async database=>{
  const insertCommand=async(prediction:string,operation:string,sentAt:string|null,submitted:string)=>database.query(
    `INSERT INTO plot_private.plot_chain_commands(namespace,broadcaster,prediction,operation,decision,signature,sent_at,submitted_at) VALUES($1,'123',$2,$3,'x',NULL,${sentAt},${submitted})`,
  [database.namespace,prediction,operation]);
  await insertCommand('stale-cancel','cancel',null,"now()-interval '1 day'");
  await insertCommand('stale-create','create',null,"now()-interval '1 day'");
  await insertCommand('fresh-cancel','cancel',null,'now()');
  await insertCommand('sent-cancel','cancel',"now()-interval '1 day'","now()-interval '2 days'");
  await legacy(database,'chain-canceled',{view:view('canceled')});
  await legacy(database,'chain-resolved',{view:view('resolved')});
  await legacy(database,'byte-invalid-pm',{providerMarketId:'void',view:view('locked')});
  await insert(database,'byte-expired');
  await database.query("UPDATE plot_private.plot_twitch_markets SET closes_at=now()-interval '3 hours',timeout_at=now()-interval '2 hours' WHERE namespace=$1 AND prediction='byte-expired'",[database.namespace]);
  await insert(database,'byte-linked-past',{providerMarketId:'pm_live'});
  await database.query("UPDATE plot_private.plot_twitch_markets SET closes_at=now()-interval '3 hours',timeout_at=now()-interval '2 hours' WHERE namespace=$1 AND prediction='byte-linked-past'",[database.namespace]);
  await insert(database,'byte-unpaid',{providerMarketId:'pm_unpaid'});
  await database.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now()-interval '1 hour',payouts_attempts=4,payouts_retry_at=now()+interval '6 hours' WHERE namespace=$1 AND prediction='byte-unpaid'",[database.namespace]);
  const migration=readFileSync('migrations/034-market-state-cleanup.sql','utf8');
  await database.query(migration);
  await database.query(migration);
  const commands=(await database.query<{prediction:string}>('SELECT prediction FROM plot_private.plot_chain_commands WHERE namespace=$1 ORDER BY prediction',[database.namespace])).rows.map(r=>r.prediction);
  assert.deepEqual(commands,['fresh-cancel','sent-cancel','stale-create']);
  assert.equal((await database.query("SELECT phase,source,winner FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='chain-canceled'",[database.namespace])).rows[0].phase,'canceled');
  assert.equal((await database.query("SELECT phase FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='chain-resolved'",[database.namespace])).rows[0].phase,'resolved');
  const invalid=await database.query("SELECT phase,provider_market_id,payouts_settled_at IS NOT NULL AS paid,source FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='byte-invalid-pm'",[database.namespace]);
  assert.deepEqual(invalid.rows[0],{phase:'canceled',provider_market_id:null,paid:true,source:'chain'});
  const invalidView=await database.query("SELECT view,final FROM plot_private.plot_market_views WHERE namespace=$1 AND prediction='byte-invalid-pm'",[database.namespace]);
  assert.deepEqual(invalidView.rows[0],{view:null,final:true});
  const expired=await row(database,'byte-expired');
  assert.equal(expired.phase,'canceled');
  assert.ok(expired.chain_settled_at&&expired.payouts_settled_at);
  assert.equal((await row(database,'byte-linked-past')).phase,'open');
  const unpaid=await database.query("SELECT payouts_retry_at,payouts_attempts,payouts_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='byte-unpaid'",[database.namespace]);
  assert.equal(unpaid.rows[0].payouts_retry_at,null);
  assert.equal(unpaid.rows[0].payouts_attempts,4);
  assert.equal(unpaid.rows[0].payouts_settled_at,null);
}));
