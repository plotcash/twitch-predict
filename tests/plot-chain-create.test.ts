import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Pool} from 'pg';
import {reconcileTwitchMarkets,type ReconciledPlotMarketChain} from '../src/cloud/plot/twitch.js';

const now=1_900_000_000_000;
const row={broadcaster:'b',prediction:'p',outcomes:['yes','no'],wallet:'wallet',phase:'open',closes_at:new Date(now+120000),timeout_at:new Date(now+360000)};
function database(){let reserved=false;return {query:async(sql:string)=>{
 if(sql.startsWith('SELECT * FROM'))return {rows:[row]};
 if(sql.startsWith('SELECT signature'))return {rows:[]};
 if(sql.startsWith('INSERT INTO')){if(reserved)return {rowCount:0};reserved=true;return {rowCount:1};}
 if(sql.startsWith('UPDATE'))return {rowCount:1};
 if(sql.startsWith('DELETE'))return {rowCount:0};throw new Error('unexpected query');
 }};}
test('creation is reserved before submission and an ambiguous send is never repeated',async()=>{
 const db=database();let sends=0,exists=false;
 const chain:ReconciledPlotMarketChain={exists:async()=>exists,create:async()=>{sends++;throw new Error('response lost');},read:async()=>({phase:'open'}),lock:async()=>{},resolve:async()=>{},cancel:async()=>{}};
 await assert.rejects(reconcileTwitchMarkets(db as unknown as Pool,'ns',chain,now),/response lost/);
 await reconcileTwitchMarkets(db as unknown as Pool,'ns',chain,now);assert.equal(sends,1);
 exists=true;await reconcileTwitchMarkets(db as unknown as Pool,'ns',chain,now);assert.equal(sends,1);
});
test('a market too close to closing is not created',async()=>{
 const db=database();let sends=0;
 const chain:ReconciledPlotMarketChain={exists:async()=>false,create:async()=>{sends++;return 'sig';},read:async()=>({phase:'open'}),lock:async()=>{},resolve:async()=>{},cancel:async()=>{}};
 await reconcileTwitchMarkets(db as unknown as Pool,'ns',chain,now+110000);assert.equal(sends,0);
});
test('a locked market with bets on one side is canceled, never resolved with fees',async()=>{
 const settle=async(phase:'open'|'locked',sides:number,market:object={})=>{
  const sent:string[]=[],db={query:async(sql:string)=>sql.startsWith('SELECT * FROM')?{rows:[{...row,...market}]}:sql.startsWith('SELECT signature')?{rows:[]}:{rowCount:1}};
  const chain:ReconciledPlotMarketChain={read:async()=>({phase,pool:100n,sides}),lock:async()=>{sent.push('lock');},resolve:async()=>{sent.push('resolve');},cancel:async()=>{sent.push('cancel');}};
  await reconcileTwitchMarkets(db as unknown as Pool,'ns',chain,now+130000);return sent;
 };
 const decided={phase:'resolved',winner:'yes'};
 assert.deepEqual(await settle('locked',1,decided),['cancel']);
 assert.deepEqual(await settle('locked',1),['cancel'],'does not wait for a result');
 assert.deepEqual(await settle('locked',2,decided),['resolve']);
 assert.deepEqual(await settle('open',1,decided),['lock'],'stakes are only final once locked');
});
