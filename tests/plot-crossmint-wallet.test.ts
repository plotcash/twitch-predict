import {test} from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,PublicKey,SystemInstruction,SystemProgram,TransactionInstruction,VersionedTransaction} from '@solana/web3.js';
import {crossmintWallet} from '../src/plot/crossmint-wallet.js';

const wallet=Keypair.generate().publicKey.toBase58();
const treasury=Keypair.generate().publicKey.toBase58();
const blockhash=Keypair.generate().publicKey.toBase58();
const usdc='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

function fake(){
  const sent:VersionedTransaction[]=[];
  const client=crossmintWallet({address:wallet,
    sendTransaction:async({serializedTransaction,options})=>{assert.equal(options.prepareOnly,true);sent.push(VersionedTransaction.deserialize(bs58.decode(serializedTransaction)));return {transactionId:`tx-${sent.length}`};},
    approve:async()=>({hash:'5'.repeat(88)}),transaction:async()=>({status:'success'})},{blockhash:async()=>blockhash});
  const decoded=(index=0)=>{
    const message=sent[index].message,keys=message.staticAccountKeys.map(key=>key.toBase58());
    return {payer:keys[0],blockhash:message.recentBlockhash,instructions:message.compiledInstructions.map(ix=>({program:keys[ix.programIdIndex],accounts:ix.accountKeyIndexes.map(i=>keys[i]),data:Buffer.from(ix.data)}))};
  };
  return {client,sent,decoded};
}

test('a Plot instruction is sent with the smart wallet as fee payer and a fresh blockhash',async()=>{
  const {client,decoded}=fake();const program=Keypair.generate().publicKey.toBase58();
  const outcome=await client.executeInstructions([{programId:program,accounts:[{pubkey:wallet,isSigner:true,isWritable:true}],data:Buffer.from([7,7]).toString('base64')}],{idempotencyKey:'k'});
  assert.equal(outcome.hash,'5'.repeat(88));
  const tx=decoded();assert.equal(tx.payer,wallet);assert.equal(tx.blockhash,blockhash);
  assert.deepEqual(tx.instructions.map(ix=>ix.program),[program]);assert.deepEqual([...tx.instructions[0].data],[7,7]);
});

test('a SOL payment is one transfer from the wallet plus the order memo',async()=>{
  const {client,decoded}=fake();
  await client.pay({destination:treasury,amount:'1000',memo:'plot-order:abc'});
  const tx=decoded();assert.deepEqual(tx.instructions.map(ix=>ix.program),[SystemProgram.programId.toBase58(),'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr']);
  const transfer=SystemInstruction.decodeTransfer(new TransactionInstruction({programId:SystemProgram.programId,keys:tx.instructions[0].accounts.map((pubkey,i)=>({pubkey:new PublicKey(pubkey),isSigner:i===0,isWritable:true})),data:tx.instructions[0].data}));
  assert.equal(transfer.fromPubkey.toBase58(),wallet);assert.equal(transfer.toPubkey.toBase58(),treasury);assert.equal(transfer.lamports,1000n);
  assert.equal(tx.instructions[1].data.toString('utf8'),'plot-order:abc');
});

test('a USDC payment creates the treasury ATA idempotently and transfers checked base units',async()=>{
  const {client,decoded}=fake();
  await client.pay({destination:treasury,amount:'1000000',mint:usdc});
  const tx=decoded();assert.deepEqual(tx.instructions.map(ix=>ix.program),['ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL','TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA']);
  const data=tx.instructions[1].data;assert.equal(data[0],12);assert.equal(data.readBigUInt64LE(1),1_000_000n);assert.equal(data[9],6);
  assert.equal(tx.instructions[1].accounts[3],wallet);
});

test('invalid amounts, unknown mints and paying yourself are refused before signing',async()=>{
  const {client,sent}=fake();
  await assert.rejects(async()=>client.pay({destination:treasury,amount:'0'}),/amount/);
  await assert.rejects(async()=>client.pay({destination:treasury,amount:'1',mint:Keypair.generate().publicKey.toBase58()}),/no soportado/);
  await assert.rejects(async()=>client.pay({destination:wallet,amount:'1'}),/treasury/);
  assert.equal(sent.length,0);
});

test('a prefetched blockhash is used once, and a failed prefetch asks again',async()=>{
  const hashes=[0,1,2].map(()=>Keypair.generate().publicKey.toBase58()),used:string[]=[];let reads=0,fail=false;
  const client=crossmintWallet({address:wallet,sendTransaction:async({serializedTransaction})=>{used.push(VersionedTransaction.deserialize(bs58.decode(serializedTransaction)).message.recentBlockhash);return {transactionId:'tx'};},approve:async()=>({hash:'5'.repeat(88)}),transaction:async()=>({status:'success'})},{blockhash:async()=>{if(fail){fail=false;throw new Error('offline');}return hashes[reads++];}});
  client.prefetch!();assert.equal(reads,1);
  await client.pay({destination:treasury,amount:'1'});await client.pay({destination:treasury,amount:'1'});
  fail=true;client.prefetch!();await client.pay({destination:treasury,amount:'1'});
  assert.deepEqual(used,hashes);
});
