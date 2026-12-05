import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {createCrossmintIntentRecovery,matchesManagedIntent} from '../src/cloud/plot/crossmint-recovery.js';
import {ManagedIntents,type ManagedIntentProof} from '../src/cloud/plot/managed-intents.js';

const owner=Keypair.generate().publicKey,program=Keypair.generate().publicKey;
const instruction=new TransactionInstruction({programId:program,keys:[{pubkey:owner,isSigner:true,isWritable:true}],data:Buffer.from([1,2,3])});
const message=new TransactionMessage({payerKey:owner,recentBlockhash:Keypair.generate().publicKey.toBase58(),instructions:[instruction]}).compileToV0Message();
const serialized=bs58.encode(new VersionedTransaction(message).serialize());
const proof:ManagedIntentProof={wallet:owner.toBase58(),programId:program.toBase58(),accounts:[{pubkey:owner.toBase58(),isSigner:true}],data:instruction.data.toString('base64'),createdAt:1000,expiresAt:6000};
const transaction={id:'provider-id',chainType:'solana',status:'failed',createdAt:new Date(3000).toISOString(),params:{transaction:serialized}};
const config={clientApiKey:'unused',serverApiKey:'test-server-key',environment:'staging' as const,projectId:'test'};
// By default the check runs inside the operation's window, when an absent transaction may still be on its way.
const history=(transactions:unknown[],now=proof.expiresAt)=>createCrossmintIntentRecovery(config,async()=>new Response(JSON.stringify({transactions})),()=>now);

test('legacy recovery matches serialized transactions and messages against the full stored instruction and window',()=>{
 assert.equal(matchesManagedIntent(transaction,proof),true);
 assert.equal(matchesManagedIntent({...transaction,params:{transaction:bs58.encode(message.serialize())}},proof),true);
 assert.equal(matchesManagedIntent(transaction,{...proof,data:'AA=='}),false);
 assert.equal(matchesManagedIntent(transaction,{...proof,accounts:[{pubkey:program.toBase58(),isSigner:true}]}),false);
 assert.equal(matchesManagedIntent(transaction,{...proof,accounts:[{pubkey:owner.toBase58(),isSigner:false}]}),false);
 assert.equal(matchesManagedIntent({...transaction,createdAt:new Date(0).toISOString()},proof),false);
 assert.equal(matchesManagedIntent({...transaction,createdAt:new Date(7000).toISOString()},proof),false);
 assert.equal(matchesManagedIntent({...transaction,params:{transaction:'invalid'}},proof),false);
});

test('legacy recovery releases only matching terminal failures and leaves uncertain outcomes pending',async()=>{
 assert.deepEqual(await history([transaction])(proof),{status:'failed'});
 assert.deepEqual(await history([{...transaction,status:'cancelled'}])(proof),{status:'failed'});
 assert.equal(await history([])(proof),null);
 assert.equal(await history([{...transaction,createdAt:new Date(0).toISOString()}])(proof),null);
 for(const status of ['awaiting-approval','pending','success',''])assert.equal(await history([{...transaction,status}])(proof),null);
 assert.equal(await history([transaction,{...transaction,id:'another',status:'pending'}])(proof),null);
});

test('legacy recovery returns a successful signature for on-chain verification',async()=>{
 assert.deepEqual(await history([transaction,{...transaction,id:'success',status:'success',onChain:{txId:'signature'}}])(proof),{signature:'signature'});
});

test('unavailable or incomplete provider history never releases an operation',async()=>{
 const unavailable=createCrossmintIntentRecovery(config,async()=>new Response('',{status:503}));
 await assert.rejects(unavailable(proof),/Could not check/);
 const full=Array.from({length:100},()=>transaction);
 assert.equal(await history(full)(proof),null);
});

test('server reconciliation persists a matched failure using the authenticated user and intent',async()=>{
 let status='prepared';const queries:{sql:string;values:unknown[]}[]=[];
 const stored={id:'intent',status,signature:null,expires_at:new Date(proof.expiresAt),created_at:new Date(proof.createdAt),program_id:proof.programId,accounts:proof.accounts,instruction:proof.data,wallet:proof.wallet};
 const pool={query:async(sql:string,values:unknown[]=[])=>{queries.push({sql,values});if(sql.startsWith('UPDATE'))status='failed';return {rowCount:1,rows:[{...stored,status}]};}};
 const service=new ManagedIntents(pool as never,async()=>{throw new Error('unexpected build');},{} as never,program,undefined,undefined,history([transaction]));
 assert.equal((await service.reconcile('user','intent')).status,'failed');
 const update=queries.find(q=>q.sql.startsWith('UPDATE'))!;
 assert.deepEqual(update.values,['intent','user']);
 assert.match(update.sql,/status='prepared' AND signature IS NULL/);
});

test('an operation the wallet never created is released once its window and a grace period have passed',async()=>{
 const later=proof.expiresAt+10*60_000+1,other=(status:string,at:number)=>({id:'other',chainType:'solana',status,createdAt:new Date(at).toISOString(),params:{transaction:'unreadable'}});
 assert.deepEqual(await history([],later)(proof),{status:'failed'});
 assert.equal(await history([],proof.expiresAt+10*60_000)(proof),null,'it may still be on its way');
 // Failed transactions and those far from the window prove nothing about this operation.
 assert.deepEqual(await history([other('failed',3000),other('cancelled',3000),other('success',proof.createdAt-60_001),other('success',later)],later)(proof),{status:'failed'});
 // Anything live around that time might be it, even when it cannot be read.
 for(const tx of [other('pending',3000),other('awaiting-approval',proof.expiresAt+60_000),other('success',proof.createdAt-30_000),{...other('success',0),createdAt:'not a date'}])
  assert.equal(await history([tx],later)(proof),null);
 // A matching transaction is never ignored, whatever the time.
 assert.equal(await history([{...transaction,status:'pending'}],later)(proof),null);
 const full=Array.from({length:100},()=>other('failed',3000));
 assert.equal(await createCrossmintIntentRecovery(config,async()=>new Response(JSON.stringify({transactions:full})),()=>later)(proof),null,'an incomplete history proves nothing');
});
