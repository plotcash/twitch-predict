import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {ManagedPurchaseClient,NotSubmittedError,type ManagedWalletClient} from '../src/plot/managed-wallet.js';
import {crossmintWallet} from '../src/plot/crossmint-wallet.js';

const wallet=Keypair.generate().publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58();
const usdc='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
function memory(){const data=new Map<string,string>();return {getItem:async(k:string)=>data.get(k)??null,setItem:async(k:string,v:string)=>{data.set(k,v);},deleteItem:async(k:string)=>{data.delete(k);}};}
const api={request:async(path:string)=>path.endsWith('/prepare')?{recipient,units:'1000000',expiresAt:new Date(Date.now()+60_000).toISOString()}:{id:'a'.repeat(64),wallet,amount:'1000'}};
async function quoted(pay:ManagedWalletClient['pay']){
  const client=new ManagedPurchaseClient(memory(),api as never,'scope',wallet,{providerName:'Test',executeInstructions:async()=>({}),pay},'USDC',usdc);
  await client.start('key-1','plot-1000');await client.quote();return client;
}

test('a cancelled confirmation leaves the purchase quoted so the same quote can be paid again',async()=>{
  let attempts=0;
  const client=await quoted(async()=>{attempts++;if(attempts===1)throw new NotSubmittedError('Cancelaste la confirmación.');return {hash:'2'.repeat(88)};});
  await assert.rejects(client.pay(),/Cancelaste/);
  assert.equal((await client.state())?.stage,'quoted');
  const paid=await client.pay();assert.equal(paid.signature,'2'.repeat(88));assert.equal(attempts,2);
});

test('an ambiguous provider failure stays submitted and is never retried blindly',async()=>{
  const client=await quoted(async()=>{throw new Error('network dropped');});
  await assert.rejects(client.pay(),/network dropped/);
  assert.equal((await client.state())?.stage,'submitted');
  await assert.rejects(client.pay(),/Prepare the purchase first\./);
});

type Status={status:string;onChain?:{txId?:string}};
function adapter(approve:()=>Promise<{hash?:string}>,status:Status,prepare:()=>Promise<{transactionId:string}>=async()=>({transactionId:'tx-1'})){
  return crossmintWallet({address:wallet,sendTransaction:prepare,approve,transaction:async()=>status},{blockhash:async()=>Keypair.generate().publicKey.toBase58()});
}
const fail=(name:string)=>async()=>{const error=new Error('x');error.name=name;throw error;};

test('a slow or rejected confirmation is retryable only when Crossmint says the transaction never went out',async()=>{
  for(const status of ['awaiting-approval','cancelled','failed'])
    await assert.rejects(adapter(fail('OtpExpiredError'),{status}).pay({destination:recipient,amount:'1'}),(e:unknown)=>e instanceof NotSubmittedError);
  await assert.rejects(adapter(fail('NetworkError'),{status:'pending'}).pay({destination:recipient,amount:'1'}),(e:unknown)=>!(e instanceof NotSubmittedError));
});

test('a failure while preparing is never a submission, and the prepared id reaches the caller first',async()=>{
  await assert.rejects(adapter(async()=>({hash:'h'}),{status:'success'},fail('ApiError')).pay({destination:recipient,amount:'1'}),(e:unknown)=>e instanceof NotSubmittedError);
  const refs:string[]=[];
  assert.deepEqual(await adapter(async()=>({hash:'h'}),{status:'success'}).pay({destination:recipient,amount:'1'},{onPrepared:ref=>{refs.push(ref);}}),{hash:'h'});
  assert.deepEqual(refs,['tx-1']);
});

test('a purchase left ambiguous recovers from the provider: unsent goes back to quoted, sent keeps the hash',async()=>{
  for(const [found,stage,signature] of [[{sent:false},'quoted',undefined],[{sent:true,hash:'3'.repeat(88)},'submitted','3'.repeat(88)],[{sent:true},'submitted',undefined]] as const){
    const store=memory();
    const client=new ManagedPurchaseClient(store,api as never,'scope',wallet,{providerName:'Test',executeInstructions:async()=>({}),pay:async(_p,hooks)=>{await hooks?.onPrepared?.('tx-9');throw new Error('timeout');},lookup:async()=>found},'USDC',usdc);
    await client.start('key-1','plot-1000');await client.quote();
    await assert.rejects(client.pay(),/timeout/);
    const recovered=await client.recover();
    assert.equal(recovered?.stage,stage);assert.equal(recovered?.signature,signature);
  }
});

test('an approval that resolves with a failed on-chain transaction is reported as not submitted',async()=>{
  await assert.rejects(adapter(async()=>({}),{status:'failed'}).pay({destination:recipient,amount:'1'}),(e:unknown)=>e instanceof NotSubmittedError&&/could not be placed on-chain/.test((e as Error).message));
  assert.deepEqual(await adapter(async()=>({}),{status:'success',onChain:{txId:'3'.repeat(88)}}).pay({destination:recipient,amount:'1'}),{hash:'3'.repeat(88)});
});
