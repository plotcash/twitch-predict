import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {Keypair,PublicKey,Transaction,TransactionInstruction,type VersionedTransactionResponse} from '@solana/web3.js';
import {testDatabaseUrl} from './fixtures/database.js';
import {ManagedIntents,initializeManagedIntents,type ManagedRentFunding} from '../src/cloud/plot/managed-intents.js';

const url=testDatabaseUrl,options={skip:!url};
const program=Keypair.generate().publicKey,identity='c'.repeat(64),RENT=566_500n,FLOOR=329_600;
const policy={maxRent:2_000_000n,maxPerUser:5_000_000n,maxGlobal:50_000_000n,maxAccountsPerUser:5,maxAccountsGlobal:50};

/** A devnet stand-in: the wallet balance only grows when a top-up confirms, a little later than it is sent. */
function devnet(){
 let balance=0,position=false;const sent:bigint[]=[],landed=new Set<string>();
 const transactions=new Map<string,{finalized:VersionedTransactionResponse|null;confirmed:VersionedTransactionResponse|null}>();
 return {
  sent,transactions,setPosition:(value:boolean)=>{position=value;},
  connection:{
   getAccountInfo:async()=>position?{data:Buffer.alloc(0)}:null,
   getBalance:async()=>balance,getMinimumBalanceForRentExemption:async()=>FLOOR,
   getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
   getBlockHeight:async()=>0,
   getSignatureStatuses:async([signature]:string[])=>({value:[landed.has(signature)?{err:null,confirmationStatus:'confirmed'}:null]}),
   sendRawTransaction:async(raw:Buffer)=>{const tx=Transaction.from(raw);sent.push(tx.instructions[0].data.readBigUInt64LE(4));return 'sent';},
   confirmTransaction:async({signature}:{signature:string})=>{await new Promise(r=>setTimeout(r,40));landed.add(signature);balance+=Number(sent.at(-1));return {value:{err:null}};},
   getTransaction:async(signature:string,{commitment}:{commitment:string})=>transactions.get(signature)?.[commitment as 'finalized'|'confirmed']??null,
  },
 };
}

async function harness(funding:Partial<ManagedRentFunding>={}){
 const schema=`plot_rent_${randomUUID().replace(/-/g,'')}`,admin=new pg.Pool({connectionString:url,max:1});
 await admin.query(`CREATE SCHEMA ${schema}`);
 const pool=new pg.Pool({connectionString:url,max:6,options:`-c search_path=${schema}`});
 await initializeManagedIntents(pool);
 const chain=devnet(),wallet=Keypair.generate().publicKey,builds:string[]=[];
 const instruction=new TransactionInstruction({programId:program,keys:[{pubkey:wallet,isSigner:true,isWritable:true},{pubkey:PublicKey.default,isSigner:false,isWritable:false}],data:Buffer.from([1,2,3,4])});
 const build=async(request:{idempotencyKey:string})=>{builds.push(request.idempotencyKey);return {transaction:{instructions:[instruction]},rentLamports:RENT,newAccounts:1,lastValidBlockHeight:100};};
 const service=new ManagedIntents(pool,build as never,chain.connection as never,program,60_000,{payer:Keypair.generate(),policy,...funding});
 const prepare=(key='bet-1')=>service.prepare({userId:'user',idempotencyKey:key,wallet:wallet.toBase58(),operation:'place_prediction',parameters:{amount:'10',marketIdentity:identity,option:0,sequence:'0'}});
 const warm=()=>service.warm({userId:'user',wallet:wallet.toBase58(),marketIdentity:identity});
 const close=async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();};
 return {service,pool,chain,wallet,builds,prepare,warm,close};
}

test('warming the bet sheet pays the position rent once, and prepare finds the wallet funded',options,async()=>{
 const h=await harness();try{
  assert.deepEqual(await h.warm(),{status:'funded'});
  assert.deepEqual(await h.warm(),{status:'funded'}); // Same wallet and market: the grant is reused, nothing is sent.
  await h.prepare();
  assert.deepEqual(h.chain.sent,[RENT+BigInt(FLOOR)]);
 }finally{await h.close();}
});

test('a prepare that races a warm-up waits for the same top-up instead of paying twice',options,async()=>{
 const h=await harness();try{
  await Promise.all([h.warm(),h.prepare('bet-a'),h.warm(),h.prepare('bet-b')]);
  assert.deepEqual(h.chain.sent,[RENT+BigInt(FLOOR)]);
  const {rows}=await h.pool.query('SELECT count(*)::int n FROM plot_managed_rent_grants');assert.equal(rows[0].n,1);
 }finally{await h.close();}
});

test('warming a market where the wallet already has a position sends nothing',options,async()=>{
 const h=await harness();try{
  h.chain.setPosition(true);
  assert.deepEqual(await h.warm(),{status:'not_needed'});
  assert.deepEqual(h.chain.sent,[]);assert.deepEqual(h.builds,[]);
 }finally{await h.close();}
});

test('rent limits renew after their window while the lifetime total still applies',options,async()=>{
 const h=await harness({policy:{...policy,maxAccountsPerUser:1},maxTotal:10_000_000n});try{
  // Yesterday's grant no longer counts against today's one-per-user limit.
  await h.pool.query(`INSERT INTO plot_managed_rent_grants(user_id,wallet,lamports,signature,idempotency_key,request_hash,transaction_bytes,blockhash,last_valid_block_height,status,created_at)
   VALUES('user','old',896100,'old-signature','old','old','',$1,1,'confirmed',now()-interval '2 days')`,[PublicKey.default.toBase58()]);
  assert.deepEqual(await h.warm(),{status:'funded'});
 }finally{await h.close();}
 const capped=await harness({maxTotal:1_000_000n});try{
  await capped.pool.query(`INSERT INTO plot_managed_rent_grants(user_id,wallet,lamports,signature,idempotency_key,request_hash,transaction_bytes,blockhash,last_valid_block_height,status,created_at)
   VALUES('someone','old',500000,'old-signature','old','old','',$1,1,'confirmed',now()-interval '30 days')`,[PublicKey.default.toBase58()]);
  await assert.rejects(capped.warm(),/Sponsor rent limit reached/);assert.deepEqual(capped.chain.sent,[]);
 }finally{await capped.close();}
});

test('a confirmed but not yet finalized bet is submitted, and reconcile confirms it once finalized',options,async()=>{
 const h=await harness();try{
  const intent=await h.prepare(),signature='5'.repeat(88);
  const executed={meta:{err:null},blockTime:Math.floor(Date.now()/1000),transaction:{message:{
   accountKeys:[h.wallet,PublicKey.default,program],
   instructions:[{programIdIndex:2,accounts:[0,1],data:Buffer.from([1,2,3,4])}],isAccountSigner:(index:number)=>index===0,
  }}} as unknown as VersionedTransactionResponse;
  h.chain.transactions.set(signature,{finalized:null,confirmed:executed});
  assert.deepEqual(await h.service.submit('user',intent.id,signature),{signature,status:'submitted'});
  assert.deepEqual(await h.service.submit('user',intent.id,signature),{signature,status:'submitted'}); // Retried submit.
  assert.equal((await h.service.reconcile('user',intent.id)).status,'submitted');
  h.chain.transactions.set(signature,{finalized:executed,confirmed:executed});
  assert.equal((await h.service.reconcile('user',intent.id)).status,'confirmed');
  assert.deepEqual(await h.service.submit('user',intent.id,signature),{signature,status:'confirmed'});
 }finally{await h.close();}
});
