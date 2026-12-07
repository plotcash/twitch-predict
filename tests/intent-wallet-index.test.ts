import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Pool,type PoolClient} from 'pg';
import {Keypair} from '@solana/web3.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {PlotSponsor,type SponsorPolicy,type SponsorDependencies} from '../src/plot/sponsor.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';

// Intent lookups as the code runs them (#132): Byte account bets, recoverIntentOwner, Byte bet building and the worker's pending scan.
const byteAccountBets="SELECT id,user_id,status,signature,program_id,instruction,accounts,created_at FROM plot_managed_intents WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction' AND status IN ('submitted','confirmed')";
const recoverOwner=(table:string)=>`SELECT id,user_id FROM ${table} WHERE wallet=$1 AND idempotency_key=$2 ORDER BY created_at LIMIT 2`;
const byteBetBuilder=`SELECT program_id,instruction,accounts FROM plot_managed_intents WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction'
       AND status IN ('submitted','confirmed') AND accounts->0->>'pubkey'=$3`;
const pendingScan="SELECT id,user_id FROM plot_managed_intents WHERE program_id=$1 AND operation='place_prediction' AND status='submitted' AND signature IS NOT NULL ORDER BY created_at DESC LIMIT 100";
// The intent SQL of the code before #132 (managed-intents.ts prepare and submit).
const previousInsert=`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now()+($10 * interval '1 millisecond'),'prepared') RETURNING *`;
const previousSubmit='UPDATE plot_managed_intents SET status=$1,signature=$2 WHERE id=$3';

async function plan(client:PoolClient,sql:string,values:unknown[]):Promise<string>{
 await client.query('BEGIN');
 try{
  await client.query('SET LOCAL enable_seqscan=off');
  const {rows}=await client.query<{'QUERY PLAN':string}>(`EXPLAIN ${sql}`,values);
  return rows.map(row=>row['QUERY PLAN']).join('\n');
 }finally{await client.query('ROLLBACK');}
}
function assertIndex(text:string,index:string){
 assert.match(text,new RegExp(`(Index Scan( Backward)? using|Bitmap Index Scan on) ${index}\\b`),`expected ${index}:\n${text}`);
}
async function assertLookups(client:PoolClient,sponsorTable:boolean){
 const wallet=Keypair.generate().publicKey.toBase58(),program=Keypair.generate().publicKey.toBase58();
 assertIndex(await plan(client,byteAccountBets,[wallet,program]),'plot_managed_intents_wallet');
 assertIndex(await plan(client,recoverOwner('plot_managed_intents'),[wallet,'key']),'plot_managed_intents_wallet');
 assertIndex(await plan(client,byteBetBuilder,[wallet,program,'market']),'plot_managed_intents_wallet');
 assertIndex(await plan(client,pendingScan,[program]),'plot_managed_intents_submitted');
 if(sponsorTable)assertIndex(await plan(client,recoverOwner('plot_sponsor_intents'),[wallet,'key']),'plot_sponsor_intents_wallet');
}

test('wallet and pending lookups of managed and sponsor intents use an index',sqlOptions,()=>withDatabase(async db=>{
 const schema=`sponsor_${randomUUID().replaceAll('-','')}`;await db.query(`CREATE SCHEMA ${schema}`);
 const pool=new Pool({connectionString:testDatabaseUrl,options:`-c search_path=${schema}`});
 try{
  const sponsor=new PlotSponsor(pool,Keypair.generate(),{maxFee:0n,maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxNewAccounts:0,maxAccountsPerUser:0,maxAccountsGlobal:0,maxRequestsPerHour:1} as SponsorPolicy,{} as SponsorDependencies);
  // Twice, as a restart of the server and the worker does.
  for(let run=0;run<2;run++){await initializeManagedIntents(pool);await sponsor.initialize();}
  const client=await pool.connect();
  try{await assertLookups(client,true);}finally{client.release();}
 }finally{await pool.end();await db.query(`DROP SCHEMA ${schema} CASCADE`);}
 // The app database, where migrate() applied 026.
 const client=await db.pool.connect();
 try{await assertLookups(client,false);}finally{client.release();}
}));

test('026 re-applies cleanly and the previous intent queries still run',sqlOptions,()=>withDatabase(async db=>{
 const migration=readFileSync('migrations/026-plot-managed-intents-wallet.sql','utf8');
 await db.query(migration);await db.query(migration);
 const id=randomUUID(),wallet=Keypair.generate().publicKey.toBase58(),program=Keypair.generate().publicKey.toBase58(),signature='5'.repeat(88);
 try{
  const {rows:[inserted]}=await db.query(previousInsert,[id,'user',`key-${id}`,'hash',wallet,'place_prediction',program,'data',JSON.stringify([{pubkey:wallet,isSigner:true,isWritable:true}]),60_000]);
  assert.equal(inserted.status,'prepared');
  assert.equal((await db.query(previousSubmit,['submitted',signature,id])).rowCount,1);
  const {rows}=await db.query(byteAccountBets,[wallet,program]);
  assert.deepEqual(rows.map(row=>[row.id,row.status,row.signature]),[[id,'submitted',signature]]);
  const {rows:pending}=await db.query(pendingScan,[program]);
  assert.deepEqual(pending.map(row=>row.id),[id]);
 }finally{await db.query('DELETE FROM plot_managed_intents WHERE id=$1',[id]);}
}));
