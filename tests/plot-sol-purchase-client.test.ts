import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {prepareSolPayment} from '../src/cloud/plot/sol-payment.js';
import {SolPurchaseClient,DefinitivePreflightError} from '../src/plot/sol-purchase.js';

test('purchase signs once, retains exact bytes through ambiguous broadcast, then reconciles',async()=>{
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),wallet=payer.publicKey.toBase58();
 const tx=prepareSolPayment({id:'a'.repeat(64),wallet,recipient,lamports:1234,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 const quote={transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'1234',expiresAt:new Date(Date.now()+60000).toISOString()};
 const state=new Map<string,string>(),store={async getItem(k:string){return state.get(k)??null;},async setItem(k:string,v:string){state.set(k,v);}};
 let signCount=0,broadcastCount=0,first='';
 const signer={async connect(){return {publicKey:payer.publicKey};},async signTransaction(value:Transaction){signCount++;value.sign(payer);return value;}};
 const broadcaster={async expiredAbsent(){return false;},async send(bytes:Uint8Array){broadcastCount++;const encoded=Buffer.from(bytes).toString('base64');if(broadcastCount===1){first=encoded;throw Error('ambiguous');}assert.equal(encoded,first);return bs58.encode(Transaction.from(bytes).signature!);}};
 const api={async request(path:string){if(path.endsWith('/prepare'))return quote;if(path.endsWith('/payment'))return {wallet,amount:'600',finalized:true};return {id:'a'.repeat(64),wallet,amount:'600'};}};
 const client=new SolPurchaseClient(store,api,'test',wallet,signer,broadcaster);
 await client.start('key','small');await client.quote();await assert.rejects(client.pay(),/ambiguous/);assert.equal((await client.state())?.stage,'signed');
 await assert.rejects(client.expireAbsent(),/Cannot prove the payment was not sent\./);await client.retryBroadcast();await client.reconcile();assert.equal((await client.state())?.stage,'finalized');assert.equal(signCount,1);assert.equal(broadcastCount,2);
});

test('purchase rejects mismatched transfer terms before wallet signature',async()=>{
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),wallet=payer.publicKey.toBase58();
 const tx=prepareSolPayment({id:'b'.repeat(64),wallet,recipient,lamports:10,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 const state=new Map<string,string>(),store={async getItem(k:string){return state.get(k)??null;},async setItem(k:string,v:string){state.set(k,v);}};let calls=0;
 const api={async request(path:string){return path.endsWith('/prepare')?{transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'11',expiresAt:new Date(Date.now()+60000).toISOString()}:{id:'b'.repeat(64),wallet,amount:'600'};}};
 const client=new SolPurchaseClient(store,api,'test',wallet,{async connect(){calls++;return {publicKey:payer.publicKey};},async signTransaction(t){return t;}},{async expiredAbsent(){return false;},async send(){return '';}});
 await client.start('key','small');await assert.rejects(client.quote(),/does not match/);assert.equal(calls,0);
});

test('only unsigned orders may be abandoned',async()=>{
 const values=new Map<string,string>(),store={async getItem(k:string){return values.get(k)??null;},async setItem(k:string,v:string){values.set(k,v);}};
 const payer=Keypair.generate(),wallet=payer.publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();
 const tx=prepareSolPayment({id:'c'.repeat(64),wallet,recipient,lamports:10,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 let expired=false;
 const client=new SolPurchaseClient(store,{async request(path){return path.endsWith('/prepare')?{transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'10',expiresAt:new Date(Date.now()+60000).toISOString()}:{id:'c'.repeat(64),wallet,amount:'600'};}},'test',wallet,{async connect(){return {publicKey:payer.publicKey};},async signTransaction(t){t.sign(payer);return t;}},{async expiredAbsent(){return expired;},async send(){throw new DefinitivePreflightError('rejected');}});
 await client.start('first','small');await client.quote();await client.abandon();assert.equal(await client.state(),null);
 await client.start('second','small');await client.quote();await assert.rejects(client.pay(),/rejected/);await assert.rejects(client.abandon(),/signed/);await assert.rejects(client.expireAbsent(),/The payment may still confirm\./);expired=true;await client.expireAbsent();assert.equal((await client.state())?.stage,'expired_absent');await client.start('third','small');
});

test('a preflight rejection after an ambiguous retry cannot prove absence',async()=>{
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),wallet=payer.publicKey.toBase58(),values=new Map<string,string>();
 const store={async getItem(k:string){return values.get(k)??null;},async setItem(k:string,v:string){values.set(k,v);}};
 const tx=prepareSolPayment({id:'d'.repeat(64),wallet,recipient,lamports:10,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 const api={async request(path:string){return path.endsWith('/prepare')?{transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'10',expiresAt:new Date(Date.now()+60000).toISOString()}:{id:'d'.repeat(64),wallet,amount:'600'};}};
 let attempts=0;const broadcaster={async expiredAbsent(){return true;},async send():Promise<string>{if(++attempts===2)throw Error('connection lost');throw new DefinitivePreflightError('rejected');}};
 const client=new SolPurchaseClient(store,api,'test',wallet,{async connect(){return {publicKey:payer.publicKey};},async signTransaction(value){value.sign(payer);return value;}},broadcaster);
 await client.start('key','small');await client.quote();await assert.rejects(client.pay(),/rejected/);await assert.rejects(client.retryBroadcast(),/connection lost/);await assert.rejects(client.retryBroadcast(),/rejected/);assert.equal((await client.state())?.broadcastOutcome,'unknown');await assert.rejects(client.expireAbsent(),/Cannot prove the payment was not sent\./);
});

test('a quote that expires while the wallet is open is never broadcast',async()=>{
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),wallet=payer.publicKey.toBase58(),values=new Map<string,string>();
 const store={async getItem(k:string){return values.get(k)??null;},async setItem(k:string,v:string){values.set(k,v);}},expiry=Date.now()+300;
 const tx=prepareSolPayment({id:'e'.repeat(64),wallet,recipient,lamports:10,createdAt:Date.now(),expiresAt:expiry},Keypair.generate().publicKey.toBase58());
 const api={async request(path:string){return path.endsWith('/prepare')?{transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'10',expiresAt:new Date(expiry).toISOString()}:{id:'e'.repeat(64),wallet,amount:'600'};}};
 let sends=0;const client=new SolPurchaseClient(store,api,'test',wallet,{async connect(){return {publicKey:payer.publicKey};},async signTransaction(value){await new Promise(resolve=>setTimeout(resolve,400));value.sign(payer);return value;}},{async expiredAbsent(){return false;},async send(){sends++;return '';}});
 await client.start('key','small');await client.quote();await assert.rejects(client.pay(),/The quote expired before sending\./);assert.equal(sends,0);
});

test('a failed persistence of the send intent prevents broadcasting',async()=>{
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey.toBase58(),wallet=payer.publicKey.toBase58(),values=new Map<string,string>();
 const store={async getItem(k:string){return values.get(k)??null;},async setItem(k:string,v:string){if(JSON.parse(v)?.broadcastOutcome==='unknown')throw Error('storage unavailable');values.set(k,v);}};
 const tx=prepareSolPayment({id:'f'.repeat(64),wallet,recipient,lamports:10,createdAt:Date.now(),expiresAt:Date.now()+60000},Keypair.generate().publicKey.toBase58());
 const api={async request(path:string){return path.endsWith('/prepare')?{transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'10',expiresAt:new Date(Date.now()+60000).toISOString()}:{id:'f'.repeat(64),wallet,amount:'600'};}};
 let sends=0;const client=new SolPurchaseClient(store,api,'test',wallet,{async connect(){return {publicKey:payer.publicKey};},async signTransaction(value){value.sign(payer);return value;}},{async expiredAbsent(){return false;},async send(){sends++;return '';}});
 await client.start('key','small');await client.quote();await assert.rejects(client.pay(),/storage unavailable/);assert.equal(sends,0);assert.equal((await client.state())?.broadcastOutcome,'not_sent');
});

test('Phantom SOL purchase binds each new package to its PLOT amount',async()=>{
 const payer=Keypair.generate(),wallet=payer.publicKey.toBase58();
 for(const [pack,amount] of [['plot-1000','1000'],['plot-3000','3000'],['plot-5000','5000']] as const){
  const state=new Map<string,string>(),store={async getItem(k:string){return state.get(k)??null;},async setItem(k:string,v:string){state.set(k,v);}};
  const api={async request(){return {id:'a'.repeat(64),wallet,amount};}};
  const client=new SolPurchaseClient(store,api,pack,wallet,{async connect(){return {publicKey:payer.publicKey};},async signTransaction(t){return t;}},{async send(){return '';},async expiredAbsent(){return false;}});
  assert.equal((await client.start('test-order',pack)).stage,'pending');
 }
});
