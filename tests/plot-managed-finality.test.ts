import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {Keypair,PublicKey,TransactionInstruction,type VersionedTransactionResponse} from '@solana/web3.js';
import {testDatabaseUrl} from './fixtures/database.js';
import {ManagedIntents,initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';

const url=testDatabaseUrl,options={skip:!url};
const program=Keypair.generate().publicKey,identity='c'.repeat(64),BLOCKHASH=Keypair.generate().publicKey.toBase58();
type Commitment='finalized'|'confirmed';

/** A devnet stand-in for submit and reconcile: per-commitment transactions, blockhash validity and the signature history. */
function devnet(){
 const transactions=new Map<string,Partial<Record<Commitment,VersionedTransactionResponse|null>>>(),calls:string[]=[];
 const chain={transactions,calls,blockhashValid:true,history:new Set<string>(),
  // Replaces getTransaction for one test, e.g. to hold the finalized read until the confirmed one was asked for.
  getTransaction:undefined as undefined|((signature:string,commitment:Commitment)=>Promise<VersionedTransactionResponse|null>),
 };
 const connection={
  getTransaction:async(signature:string,{commitment}:{commitment:Commitment})=>{calls.push(`getTransaction:${commitment}`);return chain.getTransaction?chain.getTransaction(signature,commitment):transactions.get(signature)?.[commitment]??null;},
  isBlockhashValid:async(blockhash:string,config:{commitment:string})=>{calls.push(`isBlockhashValid:${blockhash}:${config.commitment}`);return {context:{slot:1},value:chain.blockhashValid};},
  getSignatureStatuses:async([signature]:string[],config:{searchTransactionHistory:boolean})=>{calls.push(`getSignatureStatuses:${config.searchTransactionHistory}`);return {context:{slot:1},value:[chain.history.has(signature)?{slot:1,confirmations:null,err:null,confirmationStatus:'confirmed'}:null]};},
 };
 return {chain,connection};
}

async function harness(){
 const schema=`plot_final_${randomUUID().replace(/-/g,'')}`,admin=new pg.Pool({connectionString:url,max:1});
 await admin.query(`CREATE SCHEMA ${schema}`);
 const pool=new pg.Pool({connectionString:url,max:4,options:`-c search_path=${schema}`});
 await initializeManagedIntents(pool);
 const {chain,connection}=devnet(),wallet=Keypair.generate().publicKey;
 const instruction=new TransactionInstruction({programId:program,keys:[{pubkey:wallet,isSigner:true,isWritable:true},{pubkey:PublicKey.default,isSigner:false,isWritable:false}],data:Buffer.from([1,2,3,4])});
 const build=async()=>({transaction:{instructions:[instruction]},rentLamports:0n,newAccounts:0,lastValidBlockHeight:100});
 const service=new ManagedIntents(pool,build as never,connection as never,program,60_000);
 const prepare=(key='bet-1')=>service.prepare({userId:'user',idempotencyKey:key,wallet:wallet.toBase58(),operation:'place_prediction',parameters:{amount:'10',marketIdentity:identity,option:0,sequence:'0'}});
 /** The managed wallet's transaction as the RPC returns it; `data` differs when it ran another instruction. */
 const executed=({data=[1,2,3,4],err=null as unknown}={})=>({meta:{err},blockTime:Math.floor(Date.now()/1000),transaction:{message:{
  accountKeys:[wallet,PublicKey.default,program],recentBlockhash:BLOCKHASH,
  instructions:[{programIdIndex:2,accounts:[0,1],data:Buffer.from(data)}],isAccountSigner:(index:number)=>index===0,
 }}}) as unknown as VersionedTransactionResponse;
 const stored=async(id:string)=>(await pool.query('SELECT status,signature,recent_blockhash FROM plot_managed_intents WHERE id=$1',[id])).rows[0];
 const close=async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();};
 return {service,pool,chain,prepare,executed,stored,close};
}

const signature=(digit:string)=>digit.repeat(88);

test('submit asks for the finalized and the confirmed transaction at the same time',options,async()=>{
 const h=await harness();try{
  const intent=await h.prepare(),sig=signature('5'),tx=h.executed();
  let askedConfirmed!:()=>void,parallel=false;const confirmedAsked=new Promise<void>(resolve=>{askedConfirmed=resolve;});
  // The finalized read answers only once the confirmed one was asked for; in series it gives up after a second instead.
  h.chain.getTransaction=async(_signature,commitment)=>{
   if(commitment==='confirmed'){askedConfirmed();return tx;}
   parallel=await Promise.race([confirmedAsked.then(()=>true),new Promise<false>(resolve=>setTimeout(()=>resolve(false),1000))]);
   return null;
  };
  assert.deepEqual(await h.service.submit('user',intent.id,sig),{signature:sig,status:'submitted'});
  assert.ok(parallel,'submit read the finalized transaction before asking for the confirmed one');
 }finally{await h.close();}
});

test('submit answers confirmed when finalized, submitted when only confirmed, and the same error when neither exists',options,async()=>{
 const h=await harness();try{
  const finalized=await h.prepare('final'),seen=await h.prepare('seen'),missing=await h.prepare('missing'),tx=h.executed();
  h.chain.transactions.set(signature('5'),{finalized:tx,confirmed:tx});
  h.chain.transactions.set(signature('6'),{finalized:null,confirmed:tx});
  assert.deepEqual(await h.service.submit('user',finalized.id,signature('5')),{signature:signature('5'),status:'confirmed'});
  assert.deepEqual(await h.service.submit('user',seen.id,signature('6')),{signature:signature('6'),status:'submitted'});
  await assert.rejects(h.service.submit('user',missing.id,signature('7')),/The transaction is not confirmed\./);
  assert.deepEqual(await h.stored(finalized.id),{status:'confirmed',signature:signature('5'),recent_blockhash:BLOCKHASH});
  assert.deepEqual(await h.stored(seen.id),{status:'submitted',signature:signature('6'),recent_blockhash:BLOCKHASH});
  assert.deepEqual(await h.stored(missing.id),{status:'prepared',signature:null,recent_blockhash:null});
 }finally{await h.close();}
});

test('submit uses the finalized transaction when the confirmed read fails, and fails only when the read it needs failed',options,async()=>{
 const h=await harness();try{
  const final=await h.prepare('final'),seen=await h.prepare('seen'),lost=await h.prepare('lost'),tx=h.executed();
  const answers:Record<string,Partial<Record<Commitment,VersionedTransactionResponse|null|Error>>>={
   [signature('5')]:{finalized:tx,confirmed:new Error('confirmed read down')},
   [signature('6')]:{finalized:new Error('finalized read down'),confirmed:tx},
   [signature('7')]:{finalized:null,confirmed:new Error('confirmed read down')},
  };
  h.chain.getTransaction=async(sig,commitment)=>{const answer=answers[sig]?.[commitment]??null;if(answer instanceof Error)throw answer;return answer;};
  assert.deepEqual(await h.service.submit('user',final.id,signature('5')),{signature:signature('5'),status:'confirmed'});
  assert.deepEqual(await h.service.submit('user',seen.id,signature('6')),{signature:signature('6'),status:'submitted'});
  await assert.rejects(h.service.submit('user',lost.id,signature('7')),/confirmed read down/);
  assert.deepEqual(await h.stored(final.id),{status:'confirmed',signature:signature('5'),recent_blockhash:BLOCKHASH});
  assert.deepEqual(await h.stored(seen.id),{status:'submitted',signature:signature('6'),recent_blockhash:BLOCKHASH});
  assert.deepEqual(await h.stored(lost.id),{status:'prepared',signature:null,recent_blockhash:null});
  // The same checks still apply to the finalized transaction used alone.
  const other=await h.prepare('other');
  answers[signature('8')]={finalized:h.executed({data:[9,9,9,9]}),confirmed:new Error('confirmed read down')};
  await assert.rejects(h.service.submit('user',other.id,signature('8')),/The arguments do not match\./);
 }finally{await h.close();}
});

test('submit still rejects a confirmed transaction that ran another instruction or failed on-chain',options,async()=>{
 const h=await harness();try{
  const other=await h.prepare('other'),broken=await h.prepare('broken');
  h.chain.transactions.set(signature('5'),{finalized:null,confirmed:h.executed({data:[9,9,9,9]})});
  h.chain.transactions.set(signature('6'),{finalized:null,confirmed:h.executed({err:{InstructionError:[0,'Custom']}})});
  await assert.rejects(h.service.submit('user',other.id,signature('5')),/The arguments do not match\./);
  await assert.rejects(h.service.submit('user',broken.id,signature('6')),/The transaction is not confirmed\./);
  assert.deepEqual(await h.stored(other.id),{status:'prepared',signature:null,recent_blockhash:null});
  assert.deepEqual(await h.stored(broken.id),{status:'prepared',signature:null,recent_blockhash:null});
 }finally{await h.close();}
});

test('reconcile fails a submitted bet only when its blockhash expired in finalized and the network never saw it',options,async()=>{
 const h=await harness();try{
  const submitted=async(key:string,digit:string)=>{const intent=await h.prepare(key);h.chain.transactions.set(signature(digit),{finalized:null,confirmed:h.executed()});await h.service.submit('user',intent.id,signature(digit));return intent.id;};
  const expired=await submitted('expired','5'),valid=await submitted('valid','6'),landed=await submitted('landed','7'),legacy=await submitted('legacy','8');
  // The confirmed fork it ran in was dropped: no longer visible at any commitment.
  for(const digit of ['5','6','7','8'])h.chain.transactions.delete(signature(digit));
  h.chain.history.add(signature('7'));
  await h.pool.query('UPDATE plot_managed_intents SET recent_blockhash=NULL WHERE id=$1',[legacy]); // Recorded before this change.

  h.chain.blockhashValid=true;
  assert.equal((await h.service.reconcile('user',valid)).status,'submitted');

  h.chain.blockhashValid=false;
  assert.equal((await h.service.reconcile('user',landed)).status,'submitted');
  h.chain.calls.length=0;
  assert.equal((await h.service.reconcile('user',legacy)).status,'submitted');
  assert.deepEqual(h.chain.calls,['getTransaction:finalized'],'no blockhash check for a legacy row');
  h.chain.calls.length=0;
  assert.equal((await h.service.reconcile('user',expired)).status,'failed');
  assert.deepEqual(h.chain.calls,['getTransaction:finalized',`isBlockhashValid:${BLOCKHASH}:finalized`,'getSignatureStatuses:true'],'blockhash checked in finalized, signature searched in the history');
  assert.equal((await h.service.getIntent('user',expired)).status,'failed');
  assert.deepEqual((await h.pool.query("SELECT id FROM plot_managed_intents WHERE status='submitted' ORDER BY id")).rows.map(row=>row.id),[valid,landed,legacy].sort());
 }finally{await h.close();}
});

test('reconcile still confirms a submitted bet once it finalizes, or fails it when it failed on-chain',options,async()=>{
 const h=await harness();try{
  const good=await h.prepare('good'),bad=await h.prepare('bad');
  h.chain.transactions.set(signature('5'),{finalized:null,confirmed:h.executed()});
  h.chain.transactions.set(signature('6'),{finalized:null,confirmed:h.executed()});
  await h.service.submit('user',good.id,signature('5'));await h.service.submit('user',bad.id,signature('6'));
  h.chain.blockhashValid=false;
  h.chain.transactions.set(signature('5'),{finalized:h.executed()});
  h.chain.transactions.set(signature('6'),{finalized:h.executed({err:{InstructionError:[0,'Custom']}})});
  assert.equal((await h.service.reconcile('user',good.id)).status,'confirmed');
  assert.equal((await h.service.reconcile('user',bad.id)).status,'failed');
 }finally{await h.close();}
});

test('the blockhash migration is idempotent, nullable and keeps the previous insert working',options,async()=>{
 const h=await harness();try{
  await initializeManagedIntents(h.pool);
  const {rows}=await h.pool.query("SELECT is_nullable,data_type FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='plot_managed_intents' AND column_name='recent_blockhash'");
  assert.deepEqual(rows,[{is_nullable:'YES',data_type:'text'}]);
  // The insert of the code before this change, which does not name the column.
  const id=randomUUID();
  await h.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status)
   VALUES($1,'user','old','hash',$2,'place_prediction',$3,'AQ==','[]',now(),now()+interval '1 minute','prepared')`,[id,PublicKey.default.toBase58(),program.toBase58()]);
  assert.deepEqual(await h.stored(id),{status:'prepared',signature:null,recent_blockhash:null});
 }finally{await h.close();}
});

test('initializing again does not wait on a reader of the intents (no AccessExclusiveLock once 028 is applied)',options,async()=>{
 const h=await harness();
 const {rows:[{schema}]}=await h.pool.query<{schema:string}>('SELECT current_schema() AS schema');
 // A restart of the API or the worker while a request is reading intents inside its transaction.
 const reader=await h.pool.connect(),restart=new pg.Pool({connectionString:url,max:1,options:`-c search_path=${schema} -c lock_timeout=1000`});
 try{
  await reader.query('BEGIN');await reader.query('SELECT count(*) FROM plot_managed_intents');
  await initializeManagedIntents(restart);
 }finally{await reader.query('ROLLBACK');reader.release();await restart.end();await h.close();}
});
