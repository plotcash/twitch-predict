import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,type ParsedTransactionWithMeta} from '@solana/web3.js';
import {prepareSolPayment,verifyFinalizedSolPayment} from '../src/cloud/plot/sol-payment.js';

const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();
const terms={id:'a'.repeat(64),wallet,recipient,lamports:1000,createdAt:100000,expiresAt:200000};
function fixture(){return {blockTime:150,meta:{err:null},transaction:{message:{accountKeys:[{pubkey:new PublicKey(wallet),signer:true}],instructions:[{program:'system',parsed:{type:'transfer',info:{source:wallet,destination:recipient,lamports:1000}}},{programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),parsed:`plot-order:${terms.id}`}]}}} as unknown as ParsedTransactionWithMeta;}
test('SOL payment requires the exact payer, destination, amount, order and valid time',()=>{
 const tx=fixture();verifyFinalizedSolPayment(tx,terms);
 assert.equal(prepareSolPayment(terms,Keypair.generate().publicKey.toBase58()).instructions.length,2);
 for(const change of [{wallet:recipient},{recipient:wallet},{lamports:1001},{id:'b'.repeat(64)},{createdAt:160000},{expiresAt:140000}])assert.throws(()=>verifyFinalizedSolPayment(tx,{...terms,...change}));
 assert.throws(()=>verifyFinalizedSolPayment(null,terms));
 const failed=fixture();failed.meta!.err={InstructionError:[0,'InvalidArgument']};assert.throws(()=>verifyFinalizedSolPayment(failed,terms));
 const extra=fixture();extra.transaction.message.instructions.push(extra.transaction.message.instructions[0]);assert.throws(()=>verifyFinalizedSolPayment(extra,terms));
});
