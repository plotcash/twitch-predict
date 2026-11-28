import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SendTransactionError,SystemProgram,Transaction,type Connection} from '@solana/web3.js';
import type {Pool} from 'pg';
import {prepareSolPayment,SolPaymentProvider,SolPreflightRejectedError} from '../src/cloud/plot/sol-payment.js';

const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),id='a'.repeat(64);
const wallet=payer.publicKey.toBase58();
function row(extra:Record<string,unknown>={}){
  return {id,wallet,amount:'600',recipient,lamports:'1000',payment_signature:null,created_at:new Date(Date.now()-1000),expires_at:new Date(Date.now()+600000),...extra};
}
function provider(rowValue:ReturnType<typeof row>|null,sent:Uint8Array[],failure?:Error){
  const pool={async query(){return {rows:rowValue?[rowValue]:[]};}} as unknown as Pool;
  const connection={async sendRawTransaction(bytes:Uint8Array){sent.push(bytes);if(failure)throw failure;return 'sent-signature';}} as unknown as Connection;
  return new SolPaymentProvider(pool,'test',connection,recipient,{'600':1000});
}
function signed(options:{signer?:Keypair;lamports?:number;recipient?:string;orderId?:string;sign?:boolean}={}){
  const signer=options.signer??payer;
  const tx=prepareSolPayment({id:options.orderId??id,wallet:signer.publicKey.toBase58(),recipient:options.recipient??recipient,lamports:options.lamports??1000,createdAt:Date.now()-1000,expiresAt:Date.now()+600000},Keypair.generate().publicKey.toBase58());
  if(options.sign!==false)tx.sign(signer);
  return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
}

test('backend relay broadcasts only the exact signed payment bound to a live order',async()=>{
  const sent:Uint8Array[]=[];
  assert.equal(await provider(row(),sent).broadcast(wallet,signed()),'sent-signature');
  assert.equal(sent.length,1);
});

test('backend relay rejects altered payer, destination, amount, order, expiry or signature without sending',async()=>{
  const sent:Uint8Array[]=[];
  const intruder=Keypair.generate();
  const cases:[string,()=>Promise<unknown>][]=[
    ['wrong payer',()=>provider(row(),sent).broadcast(intruder.publicKey.toBase58(),signed())],
    ['payer signs for another wallet',()=>provider(row({wallet:intruder.publicKey.toBase58()}),sent).broadcast(intruder.publicKey.toBase58(),signed())],
    ['wrong destination',()=>provider(row(),sent).broadcast(wallet,signed({recipient:Keypair.generate().publicKey.toBase58()}))],
    ['wrong amount',()=>provider(row(),sent).broadcast(wallet,signed({lamports:999}))],
    ['unknown order',()=>provider(null,sent).broadcast(wallet,signed())],
    ['expired order',()=>provider(row({expires_at:new Date(Date.now()-1)}),sent).broadcast(wallet,signed())],
    ['already paid with another signature',()=>provider(row({payment_signature:'1'.repeat(88)}),sent).broadcast(wallet,signed())],
    ['unsigned transaction',()=>provider(row(),sent).broadcast(wallet,signed({sign:false}))],
    ['extra instruction',()=>{const tx=Transaction.from(Buffer.from(signed(),'base64'));tx.add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:intruder.publicKey,lamports:1}));tx.signatures=[];tx.sign(payer);return provider(row(),sent).broadcast(wallet,tx.serialize().toString('base64'));}],
    ['malformed encoding',()=>provider(row(),sent).broadcast(wallet,'not base64!!')],
  ];
  for(const [label,run] of cases)await assert.rejects(run,()=>true,label);
  assert.equal(sent.length,0);
});

test('backend relay reports a definitive preflight rejection as such',async()=>{
  const sent:Uint8Array[]=[];
  const failure=new SendTransactionError({action:'simulate',signature:'',transactionMessage:'Blockhash not found',logs:['Program log: failed']});
  await assert.rejects(()=>provider(row(),sent,failure).broadcast(wallet,signed()),SolPreflightRejectedError);
  assert.equal(sent.length,1);
  await assert.rejects(()=>provider(row(),[],new Error('network down')).broadcast(wallet,signed()),(error:Error)=>!(error instanceof SolPreflightRejectedError));
});
