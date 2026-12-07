import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash,twitchOutcomeHash} from '../src/cloud/plot/identity.js';
import {authorizePlotMarket,plotMarketQueries} from '../src/cloud/plot/market-queries.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';
import {seedPlotMarkets} from './fixtures/plot-chain.js';

// The SQL of the code before #132, copied as text: it has to keep running on the new schema (deploy and rollback).
// src/cloud/plot/twitch.ts: TwitchProjection.register
const previousInsert=`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,broadcaster_login,broadcaster_name,operator_managed,provider_id,game_id,backed_outcome)
   VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15)`;
const previousUpsert=`${previousInsert} ON CONFLICT(namespace,broadcaster,prediction) DO UPDATE SET prediction=excluded.prediction,
   broadcaster_login=COALESCE(excluded.broadcaster_login,plot_twitch_markets.broadcaster_login),broadcaster_name=COALESCE(excluded.broadcaster_name,plot_twitch_markets.broadcaster_name)
   WHERE plot_twitch_markets.wallet=excluded.wallet AND plot_twitch_markets.operator_managed=excluded.operator_managed AND plot_twitch_markets.outcomes=excluded.outcomes AND plot_twitch_markets.closes_at=excluded.closes_at AND plot_twitch_markets.timeout_at=excluded.timeout_at AND plot_twitch_markets.title IS NOT DISTINCT FROM excluded.title AND plot_twitch_markets.outcome_labels IS NOT DISTINCT FROM excluded.outcome_labels AND plot_twitch_markets.backed_outcome IS NOT DISTINCT FROM excluded.backed_outcome RETURNING prediction`;
// src/cloud/provider-router.ts: GET /account
const previousRouter='SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2';
// src/cloud/plot/runtime.ts: binding and allMarkets
const previousBinding='SELECT outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3';
const previousAllMarkets='SELECT broadcaster,prediction,outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1';

const close=new Date(Date.now()+600_000),timeout=new Date(close.getTime()+3_600_000);
const register=(db:Database,sql:string,broadcaster:string,prediction:string,login:string|null=null)=>db.query(sql,
 [db.namespace,broadcaster,prediction,'streamer-wallet',JSON.stringify(['yes','no']),close,timeout,'Who wins?',JSON.stringify(null),login,null,false,'solana-devnet',null,null]);
const identityOf=async(db:Database,broadcaster:string,prediction:string)=>(await db.query<{market_identity:string}>(
 'SELECT market_identity FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[db.namespace,broadcaster,prediction])).rows[0]?.market_identity;
// pg's pool.query checks out a client through pool.connect synchronously; that inner connect is the same query.
const countQueries=(db:Database)=>{
 const counter={queries:0},query=db.pool.query.bind(db.pool),connect=db.pool.connect.bind(db.pool);let inQuery=false;
 db.pool.query=((...args:Parameters<typeof query>)=>{counter.queries++;inQuery=true;try{return query(...args);}finally{inQuery=false;}}) as typeof db.pool.query;
 db.pool.connect=((...args:Parameters<typeof connect>)=>{if(!inQuery)counter.queries++;return connect(...args);}) as typeof db.pool.connect;
 return counter;
};

test('market_identity matches twitchMarketHash, survives re-applying 027 and is filled by the previous INSERT and upsert',sqlOptions,()=>withDatabase(async db=>{
 // Re-applying the file (as a re-run would) does not fail, with the generated column already in place.
 await db.query(readFileSync('migrations/027-plot-market-identity.sql','utf8'));
 const {rows:[vector]}=await db.query<{hash:string}>("SELECT plot_private.twitch_market_hash('channel-123','prediction-456') AS hash");
 assert.equal(vector.hash,'6927e138b0220443bd0f9503f759f9fe3250423d7009796d2dfc98ccf3dae4a4');
 const {rows:[column]}=await db.query<{is_generated:string;data_type:string}>("SELECT is_generated,data_type FROM information_schema.columns WHERE table_schema='plot_private' AND table_name='plot_twitch_markets' AND column_name='market_identity'");
 assert.deepEqual(column,{is_generated:'ALWAYS',data_type:'text'});
 for(const [broadcaster,prediction] of [['b','p'],['ñandú','prédiction ✓'],['channel-123','prediction-456']]){
  await register(db,previousInsert,broadcaster,prediction);
  assert.equal(await identityOf(db,broadcaster,prediction),twitchMarketHash(broadcaster,prediction));
 }
 // The previous upsert updates the row and the identity stays computed.
 const upserted=await register(db,previousUpsert,'b','p','streamer_login');
 assert.equal(upserted.rowCount,1);
 const {rows:[row]}=await db.query<{broadcaster_login:string;market_identity:string}>('SELECT broadcaster_login,market_identity FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[db.namespace,'b','p']);
 assert.deepEqual(row,{broadcaster_login:'streamer_login',market_identity:twitchMarketHash('b','p')});
 await register(db,previousUpsert,'b','p-new');
 assert.equal(await identityOf(db,'b','p-new'),twitchMarketHash('b','p-new'));
 const {rows:[index]}=await db.query<{indexdef:string}>("SELECT indexdef FROM pg_indexes WHERE schemaname='plot_private' AND indexname='plot_twitch_markets_identity'");
 assert.match(index.indexdef,/\(namespace, market_identity\)/);
}));

test('the previous router, binding and authorizeMarket queries run on the new schema',sqlOptions,()=>withDatabase(async db=>{
 await register(db,previousInsert,'123','plot-a');
 assert.deepEqual((await db.query(previousRouter,[db.namespace,'solana-devnet'])).rows,[{broadcaster:'123',prediction:'plot-a'}]);
 assert.deepEqual((await db.query(previousBinding,[db.namespace,'123','plot-a'])).rows,[{outcomes:['yes','no']}]);
 const all=(await db.query<{broadcaster:string;prediction:string;outcomes:string[]}>(previousAllMarkets,[db.namespace])).rows;
 assert.deepEqual(all,[{broadcaster:'123',prediction:'plot-a',outcomes:['yes','no']}]);
 assert.ok(all.find(m=>twitchMarketHash(m.broadcaster,m.prediction)===twitchMarketHash('123','plot-a')));
}));

test('authorizePlotMarket finds one market of 200 by index and rejects an unknown identity',sqlOptions,()=>withDatabase(async db=>{
 const rows=await seedPlotMarkets(db,{count:200}),target=rows[137],queries=plotMarketQueries(db.pool,db.namespace);
 const viewed:string[]=[],authorize=authorizePlotMarket(queries,async(b,p)=>{viewed.push(`${b}:${p}`);if(p===rows[3].prediction)throw new Error('Market not initialized');return {};});
 const counter=countQueries(db);
 assert.equal(await authorize('user',Buffer.from(twitchMarketHash(target.broadcaster,target.prediction),'hex')),true);
 assert.equal(counter.queries,1,'one query per authorization');
 assert.deepEqual(viewed,[`${target.broadcaster}:${target.prediction}`],'the market is still checked on chain');
 counter.queries=0;viewed.length=0;
 assert.equal(await authorize('user',Buffer.from(twitchMarketHash('nobody','unknown'),'hex')),false);
 assert.equal(counter.queries,1);assert.deepEqual(viewed,[],'an unknown identity is never read on chain');
 // A market the chain rejects is not authorized either.
 assert.equal(await authorize('user',Buffer.from(twitchMarketHash(rows[3].broadcaster,rows[3].prediction),'hex')),false);
 // The lookup uses the identity index.
 const plan=await db.transaction(async client=>{
  await client.query('SET LOCAL enable_seqscan=off');
  return (await client.query<{'QUERY PLAN':string}>('EXPLAIN SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND market_identity=$2 LIMIT 1',[db.namespace,twitchMarketHash(target.broadcaster,target.prediction)])).rows.map(row=>row['QUERY PLAN']).join('\n');
 });
 assert.match(plan,/(Index|Bitmap Index) Scan.*plot_twitch_markets_identity/);
 // binding and markets keep the option hashes of today.
 assert.deepEqual(await queries.binding(target.broadcaster,target.prediction),{identity:twitchMarketHash(target.broadcaster,target.prediction),optionHashes:{yes:twitchOutcomeHash(target.broadcaster,target.prediction,'yes'),no:twitchOutcomeHash(target.broadcaster,target.prediction,'no')}});
 await assert.rejects(queries.binding('nobody','unknown'),{message:'Unknown market'});
 const picked=[rows[150],rows[2]],found=await queries.markets(picked.map(r=>twitchMarketHash(r.broadcaster,r.prediction)));
 assert.deepEqual(found.map(r=>r.prediction),[rows[2].prediction,rows[150].prediction],'newest first');
 assert.deepEqual(found[0].binding,await queries.binding(rows[2].broadcaster,rows[2].prediction));
 assert.deepEqual(await queries.byIdentity(twitchMarketHash(target.broadcaster,target.prediction)),{broadcaster:target.broadcaster,prediction:target.prediction});
 assert.equal(await queries.byIdentity(twitchMarketHash('nobody','unknown')),null);
}));
