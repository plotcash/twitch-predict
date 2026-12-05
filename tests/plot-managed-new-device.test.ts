import {test} from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,VersionedTransaction} from '@solana/web3.js';
import {ManagedIntentClient,ManagedPurchaseClient,NotSubmittedError,type ManagedWalletClient} from '../src/plot/managed-wallet.js';
import {crossmintWallet} from '../src/plot/crossmint-wallet.js';

// A new device makes the provider ask for an emailed code before it creates the transaction.
// Until `onPrepared` runs nothing exists, so leaving or failing there must never block the app.
const wallet=Keypair.generate().publicKey.toBase58(),program=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();
const usdc='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const request={wallet,operation:'claim' as const,parameters:{marketIdentity:'a'.repeat(64)}};
function memory(){const data=new Map<string,string>();return {data,getItem:async(k:string)=>data.get(k)??null,setItem:async(k:string,v:string)=>{data.set(k,v);},deleteItem:async(k:string)=>{data.delete(k);}};}
const api={request:async(path:string)=>path.endsWith('/submit')?{status:'confirmed'}:{id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+60_000).toISOString()}};
const provider=(execute:ManagedWalletClient['executeInstructions']):ManagedWalletClient=>({providerName:'Test',executeInstructions:execute,pay:async()=>({})});
const intent=(store:ReturnType<typeof memory>,execute:ManagedWalletClient['executeInstructions'])=>new ManagedIntentClient(store,api as never,'test',wallet,provider(execute),()=>{});
const stored=(store:ReturnType<typeof memory>)=>JSON.parse(store.data.get('plot.managed.intent.v1.test')!);
const never=()=>new Promise<never>(()=>{});
async function later<T>(ms:number,work:()=>Promise<T>){const real=Date.now;Date.now=()=>real()+ms;try{return await work();}finally{Date.now=real;}}

test('closing the tab while the provider asks for a code leaves the bet prepared, not pending',async()=>{
 const store=memory();
 const first=intent(store,never);
 await first.start('key',request);
 void first.signAndSubmit();
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(stored(store).stage,'prepared');assert.equal(stored(store).providerRef,undefined);
 // A reload loses the pending call; the next bet is not blocked.
 const reloaded=intent(store,async()=>({hash:'sig'}));
 assert.equal((await reloaded.start('next',request)).state.stage,'prepared');
});

test('the bet becomes pending only once the provider has created the transaction',async()=>{
 const store=memory(),seen:string[]=[];
 const client=intent(store,async(_i,{onPrepared})=>{seen.push(stored(store).stage);await onPrepared?.('tx-1');seen.push(`${stored(store).stage}:${stored(store).providerRef}`);return {hash:'sig'};});
 await client.start('key',request);
 assert.equal((await client.signAndSubmit()).stage,'confirmed');
 assert.deepEqual(seen,['prepared','submitting:tx-1']);
});

test('a provider failure before preparing keeps the bet retryable',async()=>{
 const store=memory();let attempts=0;
 const client=intent(store,async(_i,{onPrepared})=>{if(++attempts===1)throw new NotSubmittedError('Could not prepare the operation.');await onPrepared?.('tx-2');return {hash:'sig'};});
 await client.start('key',request);
 await assert.rejects(client.signAndSubmit(),/Could not prepare/);
 assert.equal(stored(store).stage,'prepared');
 assert.equal((await client.signAndSubmit()).stage,'confirmed');assert.equal(attempts,2);
});

test('a code entered after the operation window is never approved',async()=>{
 const store=memory();let approved=false;
 const client=intent(store,async(_i,{onPrepared})=>{await later(55_000,async()=>onPrepared?.('tx-3'));approved=true;return {hash:'sig'};});
 await client.start('key',request);
 await assert.rejects(client.signAndSubmit(),(e:unknown)=>e instanceof NotSubmittedError&&/took too long/.test(e.message));
 assert.equal(approved,false);assert.equal(stored(store).stage,'prepared');assert.equal(stored(store).providerRef,undefined);
});

test('an operation replaced in another tab is not approved and does not overwrite the new one',async()=>{
 const store=memory();let approved=false;
 const other=intent(store,never);
 const client=intent(store,async(_i,{onPrepared})=>{await other.start('other',request);await onPrepared?.('tx-4');approved=true;return {hash:'sig'};});
 await client.start('key',request);
 await assert.rejects(client.signAndSubmit(),/replaced in another tab/);
 assert.equal(approved,false);assert.equal(stored(store).key,'other');assert.equal(stored(store).stage,'prepared');
});

const purchaseApi={request:async(path:string)=>path.endsWith('/prepare')?{recipient,units:'1000000',expiresAt:new Date(Date.now()+60_000).toISOString()}:{id:'a'.repeat(64),wallet,amount:'1000'}};
async function purchase(store:ReturnType<typeof memory>,pay:ManagedWalletClient['pay'],begin=true){
 const client=new ManagedPurchaseClient(store,purchaseApi as never,'scope',wallet,{providerName:'Test',executeInstructions:async()=>({}),pay},'USDC',usdc);
 if(begin){await client.start('key-1','plot-1000');await client.quote();}return client;
}

test('a purchase stays quoted while the provider asks for a code, and a late code is never approved',async()=>{
 const store=memory();
 void (await purchase(store,never)).pay();
 await new Promise(resolve=>setTimeout(resolve,10));
 const reloaded=await purchase(store,async(_p,hooks)=>{await later(120_000,async()=>hooks?.onPrepared?.('tx-5'));return {hash:'2'.repeat(88)};},false);
 assert.equal((await reloaded.state())?.stage,'quoted');
 await assert.rejects(reloaded.pay(),/took too long/);
 assert.equal((await reloaded.state())?.stage,'quoted');
});

test('a purchase is marked submitted with the provider id once the transaction exists',async()=>{
 const store=memory(),order=()=>JSON.parse([...store.data.values()][0]);let seen:unknown;
 const client=await purchase(store,async(_p,hooks)=>{await hooks?.onPrepared?.('tx-6');seen=order();return {hash:'2'.repeat(88)};});
 assert.equal((await client.pay()).signature,'2'.repeat(88));
 assert.deepEqual([(seen as {stage:string}).stage,(seen as {providerRef:string}).providerRef],['submitted','tx-6']);
});

test('a blockhash failure is reported as not submitted',async()=>{
 const adapter=crossmintWallet({address:wallet,sendTransaction:async()=>{throw new Error('should not prepare');},approve:async()=>({}),transaction:async()=>null} as never,{blockhash:async()=>{throw new Error('rpc down');}});
 await assert.rejects(adapter.executeInstructions([{programId:program,accounts:[],data:'AQ=='}],{idempotencyKey:'k'}),(e:unknown)=>e instanceof NotSubmittedError&&/rpc down/.test(e.message));
});

// The device code can take longer than a blockhash lives (~37 s on devnet): the first prepare expires.
const EXPIRED='The transaction expired before it could be submitted. Create a new transaction.';
/** A real intent client and Crossmint adapter over a fake wallet whose prepares follow `sends`. The clock is faked
 *  so an 'expire' step advances it 60 s, as if the user typed the code; call `restore()` in a `finally`. */
function newDevice(sends:('expire'|'ok')[]){
 const real=Date.now;let offset=0;Date.now=()=>real()+offset;
 const calls:{path:string;method?:string;headers?:Record<string,string>}[]=[],used:string[]=[],approved:string[]=[],executed:string[]=[];
 const api={request:async(path:string,init:RequestInit)=>{calls.push({path,method:init.method,headers:init.headers as Record<string,string>|undefined});
  return path.endsWith('/submit')?{status:'confirmed'}:{id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+300_000).toISOString()};}};
 const adapter=crossmintWallet({address:wallet,
  sendTransaction:async({serializedTransaction})=>{used.push(VersionedTransaction.deserialize(bs58.decode(serializedTransaction)).message.recentBlockhash);
   if(sends[used.length-1]==='expire'){offset+=60_000;throw new Error(EXPIRED);}return {transactionId:`tx-${used.length}`};},
  approve:async({transactionId})=>{approved.push(transactionId);return {hash:'5'.repeat(88)};},
  transaction:async()=>({status:'success'})},
 {blockhash:async()=>Keypair.generate().publicKey.toBase58()});
 const store=memory();
 // Counts the adapter calls and the idempotencyKey each one receives.
 const counted=new Proxy(adapter,{get:(target,key,receiver)=>key==='executeInstructions'
  ?(...args:Parameters<ManagedWalletClient['executeInstructions']>)=>{executed.push(args[1].idempotencyKey);return target.executeInstructions(...args);}
  :Reflect.get(target,key,receiver)});
 const client=new ManagedIntentClient(store,api as never,'test',wallet,counted,()=>{});
 return {client,store,calls,used,approved,executed,restore:()=>{Date.now=real;}};
}

test('a first bet whose device code takes 60 s is confirmed without a retry from the user',async()=>{
 const device=newDevice(['expire','ok']);
 try{
  await device.client.start('key',request);
  assert.equal((await device.client.signAndSubmit()).stage,'confirmed');
  assert.equal(device.used.length,2);assert.notEqual(device.used[0],device.used[1]);
  assert.deepEqual(device.approved,['tx-2']);
  assert.equal(stored(device.store).stage,'confirmed');assert.equal(stored(device.store).providerRef,'tx-2');
 }finally{device.restore();}
});

test('the automatic retry keeps the same intent and Idempotency-Key',async()=>{
 const device=newDevice(['expire','ok']);
 try{
  await device.client.start('key',request);
  await device.client.signAndSubmit();
  const created=device.calls.filter(call=>call.path==='/api/plot/v1/managed-intents');
  assert.equal(created.length,1);assert.equal(created[0].method,'POST');assert.equal(created[0].headers?.['Idempotency-Key'],'key');
  const submitted=device.calls.filter(call=>call.path==='/api/plot/v1/managed-intents/intent/submit');
  assert.equal(submitted.length,1);assert.equal(submitted[0].method,'POST');
  assert.equal(device.calls.length,2);
  assert.deepEqual(device.executed,['plot-intent-intent']);assert.equal(device.used.length,2);
 }finally{device.restore();}
});

test('two expiries in a row leave the bet prepared and the next try confirms it',async()=>{
 const device=newDevice(['expire','expire','ok']);
 try{
  await device.client.start('key',request);
  await assert.rejects(device.client.signAndSubmit(),(e:unknown)=>e instanceof NotSubmittedError&&/expired before it could be sent/.test(e.message));
  assert.equal(stored(device.store).stage,'prepared');assert.equal(stored(device.store).providerRef,undefined);
  assert.equal(device.used.length,2);assert.equal(device.approved.length,0);
  assert.equal((await device.client.signAndSubmit()).stage,'confirmed');
  assert.equal(device.used.length,3);assert.deepEqual(device.approved,['tx-3']);
 }finally{device.restore();}
});
