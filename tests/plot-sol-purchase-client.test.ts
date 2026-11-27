import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {prepareSolPayment} from '../src/cloud/plot/sol-payment.js';
import {SolPurchaseClient} from '../src/plot/sol-purchase.js';

test('purchase signs once, retains exact bytes through ambiguous broadcast, then reconciles',async()=>{
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),wallet=payer.publicKey.toBase58();
 const tx=prepareSolPayment({id:'a'.repeat(64),wallet,recipient,lamports:1234,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 const quote={transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'1234',expiresAt:new Date(Date.now()+60000).toISOString()};
 const state=new Map<string,string>(),store={async getItem(k:string){return state.get(k)??null;},async setItem(k:string,v:string){state.set(k,v);}};
 let signCount=0,broadcastCount=0,first='';
 const signer={async connect(){return {publicKey:payer.publicKey};},async signTransaction(value:Transaction){signCount++;value.sign(payer);return value;}};
 const broadcaster={async send(bytes:Uint8Array){broadcastCount++;const encoded=Buffer.from(bytes).toString('base64');if(broadcastCount===1){first=encoded;throw Error('ambiguous');}assert.equal(encoded,first);return bs58.encode(Transaction.from(bytes).signature!);}};
 const api={async request(path:string){if(path.endsWith('/prepare'))return quote;if(path.endsWith('/payment'))return {wallet,amount:'600',finalized:true};return {id:'a'.repeat(64),wallet,amount:'600'};}};
 const client=new SolPurchaseClient(store,api,'test',wallet,signer,broadcaster);
 await client.start('key','small');await client.quote();await assert.rejects(client.pay(),/ambiguous/);assert.equal((await client.state())?.stage,'signed');
 await client.retryBroadcast();await client.reconcile();assert.equal((await client.state())?.stage,'finalized');assert.equal(signCount,1);assert.equal(broadcastCount,2);
});

test('purchase rejects mismatched transfer terms before wallet signature',async()=>{
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),wallet=payer.publicKey.toBase58();
 const tx=prepareSolPayment({id:'b'.repeat(64),wallet,recipient,lamports:10,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 const state=new Map<string,string>(),store={async getItem(k:string){return state.get(k)??null;},async setItem(k:string,v:string){state.set(k,v);}};let calls=0;
 const api={async request(path:string){return path.endsWith('/prepare')?{transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'11',expiresAt:new Date(Date.now()+60000).toISOString()}:{id:'b'.repeat(64),wallet,amount:'600'};}};
 const client=new SolPurchaseClient(store,api,'test',wallet,{async connect(){calls++;return {publicKey:payer.publicKey};},async signTransaction(t){return t;}},{async send(){return '';}});
 await client.start('key','small');await assert.rejects(client.quote(),/no coincide/);assert.equal(calls,0);
});
