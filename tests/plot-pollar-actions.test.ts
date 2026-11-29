import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,type ParsedTransactionWithMeta,type VersionedTransactionResponse} from '@solana/web3.js';
import {verifyFinalizedSolPayment} from '../src/cloud/plot/sol-payment.js';
import {verifyManagedIntent} from '../src/cloud/plot/managed-intents.js';

const wallet=Keypair.generate().publicKey.toBase58();
const recipient=Keypair.generate().publicKey.toBase58();
const program=Keypair.generate().publicKey.toBase58();
const system=PublicKey.default.toBase58();
const orderId='a'.repeat(64);

function solTransaction(instructions:unknown[],signer=wallet,blockTime=1000,feePayer?:string){
  const keys=feePayer?[{pubkey:new PublicKey(feePayer),signer:true},{pubkey:new PublicKey(wallet),signer:true}]:[{pubkey:new PublicKey(signer),signer:true}];
  return {meta:{err:null},blockTime,transaction:{message:{accountKeys:keys,instructions}}} as unknown as ParsedTransactionWithMeta;
}
const transfer=(lamports=1000,destination=recipient)=>({program:'system',parsed:{type:'transfer',info:{source:wallet,destination,lamports}}});
const memo=(text=`plot-order:${orderId}`)=>({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),parsed:text});
const terms={id:orderId,wallet,recipient,lamports:1000,createdAt:900_000,expiresAt:1_100_000};

test('a plain transfer without the order memo is accepted for managed wallets',()=>{
  verifyFinalizedSolPayment(solTransaction([transfer()]),terms);
});
test('a ComputeBudget instruction and a gas fee payer are accepted',()=>{
  verifyFinalizedSolPayment(solTransaction([{programId:new PublicKey('ComputeBudget111111111111111111111111111111'),accounts:[],data:'3GAG5eogvTjV'},transfer()],wallet,1000,Keypair.generate().publicKey.toBase58()),terms);
});
test('an unrelated program in the transaction is rejected',()=>{
  assert.throws(()=>verifyFinalizedSolPayment(solTransaction([{programId:new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),accounts:[],data:''},transfer()]),terms),/Unexpected instructions/);
});
test('a gas wallet may pay the fee while the user is the transfer source',()=>{
  verifyFinalizedSolPayment(solTransaction([transfer()],wallet,1000,Keypair.generate().publicKey.toBase58()),terms);
});
test('a transfer with the order memo is still accepted',()=>{
  verifyFinalizedSolPayment(solTransaction([transfer(),memo()]),terms);
});
test('a memo for another order is rejected',()=>{
  assert.throws(()=>verifyFinalizedSolPayment(solTransaction([transfer(),memo('plot-order:'+'b'.repeat(64))]),terms),/memo/i);
});
test('a transfer for another amount or destination is rejected',()=>{
  assert.throws(()=>verifyFinalizedSolPayment(solTransaction([transfer(999)]),terms),/mismatch/i);
  assert.throws(()=>verifyFinalizedSolPayment(solTransaction([transfer(1000,Keypair.generate().publicKey.toBase58())]),terms),/mismatch/i);
});
test('a transfer outside the order window is rejected',()=>{
  assert.throws(()=>verifyFinalizedSolPayment(solTransaction([transfer()],wallet,2_000_000),terms),/validity/i);
});

const instruction={programId:program,accounts:[{pubkey:wallet,isSigner:true,isWritable:true},{pubkey:system,isSigner:false,isWritable:false}],data:Buffer.from([1,2,3,4]).toString('base64')};
const proof={programId:program,wallet,data:instruction.data,accounts:instruction.accounts.map(account=>({pubkey:account.pubkey,isSigner:account.isSigner})),createdAt:900_000,expiresAt:1_100_000};
function intentTransaction(data=instruction.data,accounts=[0,1],blockTime=1000,signerIndex=0){
  const keys=[new PublicKey(wallet),new PublicKey(system),new PublicKey(program)];
  return {
    meta:{err:null},
    blockTime,
    transaction:{message:{accountKeys:keys,instructions:[{programIdIndex:2,accounts,data:Buffer.from(data,'base64')}],isAccountSigner:(index:number)=>index===signerIndex}},
  } as unknown as VersionedTransactionResponse;
}

test('a managed intent matches the stored instruction on-chain',()=>{
  verifyManagedIntent(intentTransaction(),proof);
});
test('a managed intent with different arguments or accounts is rejected',()=>{
  assert.throws(()=>verifyManagedIntent(intentTransaction(Buffer.from([9,9,9,9]).toString('base64')),proof),/argumentos/i);
  assert.throws(()=>verifyManagedIntent(intentTransaction(instruction.data,[0]),proof),/cuentas/i);
});
test('a managed intent must be signed by the wallet',()=>{
  assert.throws(()=>verifyManagedIntent(intentTransaction(instruction.data,[0,1],1000,1),proof),/no firmó/i);
});
test('a managed intent outside its window is rejected',()=>{
  assert.throws(()=>verifyManagedIntent(intentTransaction(instruction.data,[0,1],2_000_000),proof),/vigencia/i);
});
