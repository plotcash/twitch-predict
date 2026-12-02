import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import express from 'express';
import {Keypair,PublicKey,type Connection,type ParsedTransactionWithMeta} from '@solana/web3.js';
import {Database} from '../src/cloud/database.js';
import {testDatabaseUrl} from './fixtures/database.js';
import {SolPaymentProvider} from '../src/cloud/plot/sol-payment.js';
import {PostgresMockPaymentProvider} from '../src/cloud/plot/payment.js';
import {PaymentReconciler} from '../src/cloud/plot/reconcile.js';
import {plotRouter} from '../src/cloud/plot/router.js';
import type {CreditReceipt,PlotChain} from '../src/cloud/plot/chain.js';
const db=testDatabaseUrl;
test('SOL HTTP finalization binds terms and credits once across retries', {skip:!db||!process.env.PORTLESS_URL},async()=>{
 const d=new Database(db!,`sol_${randomUUID()}`);await d.migrate();
 const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58(),signature='1'.repeat(88);
 let currentId='', finalized=false,wrongAmount=false,calls=0,receipt:CreditReceipt|null=null;
 const connection={async getLatestBlockhash(){return {blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:123};},async getParsedTransaction(_sig:string,options:{commitment:string}){assert.equal(options.commitment,'finalized');if(!finalized)return null;return {blockTime:Math.floor(Date.now()/1000),meta:{err:null},transaction:{message:{accountKeys:[{pubkey:new PublicKey(wallet),signer:true}],instructions:[{program:'system',parsed:{type:'transfer',info:{source:wallet,destination:recipient,lamports:wrongAmount?2:1234}}},{programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),parsed:`plot-order:${currentId}`}]}}} as unknown as ParsedTransactionWithMeta;}} as unknown as Connection;
 const chain:PlotChain={async findPaymentReceipt(){return receipt;},async submitCredit(input){calls++;if(calls===1)throw new Error('ambiguous submission');receipt={...input,signature:'credit',finalized:true};return 'credit';}};
 const sol=new SolPaymentProvider(d.pool,d.namespace,connection,recipient,{'600':1234}),mock=new PostgresMockPaymentProvider(d.pool,d.namespace),payments=new PaymentReconciler(d.pool,d.namespace,sol,chain);
 const app=express();app.use(express.json());app.use('/api/plot/v1',plotRouter({sol,mock,payments,allowMockConfirmation:false,actor:async req=>{if(req.get('authorization')!=='Bearer test')throw new Error('unauthorized');return {id:'user',wallet,twitch:null};}}));
 const server=app.listen(Number(process.env.PORT),'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const post=(path:string,body:unknown={})=>fetch(`${process.env.PORTLESS_URL}/api/plot/v1${path}`,{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify(body)});
 try{
  assert.equal((await post('/orders',{idempotencyKey:'one',package:'small'})).status,200);
  currentId=createHash('sha256').update(JSON.stringify(['user','one'])).digest('hex');
  assert.equal((await post('/orders/one/prepare')).status,200);
  assert.equal((await post('/orders/one/confirm')).status,404);
  assert.equal((await post('/orders/one/payment',{signature})).status,409);assert.equal(calls,0);
  finalized=true;wrongAmount=true;assert.equal((await post('/orders/one/payment',{signature})).status,409);assert.equal(calls,0);
  wrongAmount=false;assert.equal((await post('/orders/one/payment',{signature})).status,409);
  assert.equal((await post('/orders/one/reconcile')).status,200);
  assert.equal((await post('/orders/one/payment',{signature})).status,200);assert.equal((await post('/orders/one/reconcile')).status,200);assert.equal(calls,2);
  assert.equal((await post('/orders',{idempotencyKey:'two',package:'small'})).status,200);
  currentId=createHash('sha256').update(JSON.stringify(['user','two'])).digest('hex');assert.equal((await post('/orders/two/payment',{signature})).status,409);assert.equal(calls,2);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await d.pool.query('DELETE FROM plot_private.plot_sol_payments WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_payment_orders WHERE namespace=$1',[d.namespace]);await d.close();}
});
