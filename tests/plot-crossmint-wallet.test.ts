import {test} from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,PublicKey,SystemInstruction,SystemProgram,TransactionInstruction,VersionedTransaction} from '@solana/web3.js';
import {crossmintWallet} from '../src/plot/crossmint-wallet.js';
import {NotSubmittedError} from '../src/plot/managed-wallet.js';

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

const EXPIRED='The transaction expired before it could be submitted. Create a new transaction.';
const program=Keypair.generate().publicKey.toBase58();
const instruction={programId:program,accounts:[],data:Buffer.from([1]).toString('base64')};
/** Each prepare follows `script`: an Error rejects it, anything else resolves with a new transaction id. */
function scripted(script:(Error|'ok')[],opts:{hashes?:(()=>Promise<string>)[];approve?:()=>Promise<{hash?:string}>;transaction?:()=>Promise<{status?:string}>;beforeSend?:(attempt:number)=>void}={}){
  const used:string[]=[],approved:string[]=[],hashes=[0,1,2,3].map(()=>Keypair.generate().publicKey.toBase58());let reads=0;
  const client=crossmintWallet({address:wallet,
    sendTransaction:async({serializedTransaction})=>{used.push(VersionedTransaction.deserialize(bs58.decode(serializedTransaction)).message.recentBlockhash);opts.beforeSend?.(used.length);const step=script[used.length-1];if(step instanceof Error)throw step;return {transactionId:`tx-${used.length}`};},
    approve:async({transactionId})=>{approved.push(transactionId);return opts.approve?opts.approve():{hash:'5'.repeat(88)};},
    transaction:async()=>opts.transaction?opts.transaction():{status:'success'}},
  {blockhash:async()=>{const read=reads++;const custom=opts.hashes?.[read];return custom?custom():hashes[read];}});
  return {client,used,approved,hashes,reads:()=>reads};
}

test('an expired prepare is retried once with a newly fetched blockhash',async()=>{
  // A prefetch made while the code was awaited must not be reused by the retry: it asks for a new blockhash.
  const {client,used,approved,hashes,reads}=scripted([new Error(EXPIRED),'ok'],{beforeSend:attempt=>{if(attempt===1)client.prefetch!();}});const prepared:string[]=[];
  client.prefetch!();
  const outcome=await client.executeInstructions([instruction],{idempotencyKey:'k',onPrepared:async id=>{prepared.push(id);}});
  assert.equal(used.length,2);assert.equal(used[0],hashes[0]);assert.notEqual(used[1],hashes[1]);assert.equal(used[1],hashes[2]);assert.equal(reads(),3);
  assert.deepEqual(prepared,['tx-2']);assert.deepEqual(approved,['tx-2']);assert.equal(outcome.hash,'5'.repeat(88));
});

test('nothing is prepared again once onPrepared has run',async()=>{
  const late=scripted(['ok'],{approve:async()=>{throw new Error('Transaction expired');},transaction:async()=>({status:'pending'})});
  await assert.rejects(late.client.executeInstructions([instruction],{idempotencyKey:'k',onPrepared:async()=>{}}));
  assert.equal(late.used.length,1);
  const slow=scripted(['ok']);
  await assert.rejects(slow.client.executeInstructions([instruction],{idempotencyKey:'k',onPrepared:async()=>{throw new Error('The confirmation took too long.');}}));
  assert.equal(slow.used.length,1);assert.equal(slow.approved.length,0);
});

test('a second expiry is not retried and says the transaction expired before it was sent',async()=>{
  const {client,used,approved}=scripted([new Error(EXPIRED),new Error(EXPIRED)]);let prepared=0;
  const error=await client.executeInstructions([instruction],{idempotencyKey:'k',onPrepared:async()=>{prepared++;}}).then(()=>null,(e:unknown)=>e);
  assert.ok(error instanceof NotSubmittedError);
  assert.equal(error.message,'The transaction expired before it could be sent. Nothing was charged; you can try again.');
  assert.doesNotMatch(error.message,/previous|Retry payment/);
  assert.equal(used.length,2);assert.equal(prepared,0);assert.equal(approved.length,0);
});

test('errors that are not a blockhash expiry are not retried',async()=>{
  const limited=scripted([new Error('rate limited')]);
  await assert.rejects(limited.client.executeInstructions([instruction],{idempotencyKey:'k'}),(e:unknown)=>e instanceof NotSubmittedError&&e.message==='Could not prepare the operation: rate limited');
  assert.equal(limited.used.length,1);
  const session=scripted([new Error('The signer session expired before the code could be verified. A new code has been sent.')]);
  await assert.rejects(session.client.executeInstructions([instruction],{idempotencyKey:'k'}),(e:unknown)=>e instanceof NotSubmittedError&&e.message.startsWith('Could not prepare the operation: The signer session expired'));
  assert.equal(session.used.length,1);
  const offline=scripted([new Error(EXPIRED),'ok'],{hashes:[async()=>Keypair.generate().publicKey.toBase58(),async()=>{throw new Error('rpc down');}]});
  await assert.rejects(offline.client.executeInstructions([instruction],{idempotencyKey:'k'}),(e:unknown)=>e instanceof NotSubmittedError&&/rpc down/.test(e.message));
  assert.equal(offline.used.length,1);
});

test('a purchase payment whose prepare expires is retried the same way',async()=>{
  const {client,used,approved}=scripted([new Error(EXPIRED),'ok']);let prepared=0;
  await client.pay({destination:treasury,amount:'1000'},{onPrepared:async()=>{prepared++;}});
  assert.equal(used.length,2);assert.equal(prepared,1);assert.equal(approved.length,1);
});
