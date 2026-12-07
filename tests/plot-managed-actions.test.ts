import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Keypair,PublicKey,type ParsedTransactionWithMeta,type VersionedTransactionResponse} from '@solana/web3.js';
import {verifyFinalizedSolPayment} from '../src/cloud/plot/sol-payment.js';
import {verifyManagedIntent} from '../src/cloud/plot/managed-intents.js';
import type {ManagedWalletClient} from '../src/plot/managed-wallet.js';

/** Test double shaped like the old SDK fakes: `callProgram` executes, `sendPayment` pays. */
const managed=(fake:{solana?:{callProgram:(...a:never[])=>Promise<{hash?:string}>};sendPayment?:(...a:never[])=>Promise<{hash?:string}>}):ManagedWalletClient=>({providerName:'Test wallet',executeInstructions:async()=>fake.solana!.callProgram(),pay:async()=>fake.sendPayment!()});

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
  assert.throws(()=>verifyManagedIntent(intentTransaction(Buffer.from([9,9,9,9]).toString('base64')),proof),/The arguments do not match\./);
  assert.throws(()=>verifyManagedIntent(intentTransaction(instruction.data,[0]),proof),/accounts/i);
});
test('a managed intent must be signed by the wallet',()=>{
  assert.throws(()=>verifyManagedIntent(intentTransaction(instruction.data,[0,1],1000,1),proof),/did not sign/i);
});
test('a managed intent outside its window is rejected',()=>{
  assert.throws(()=>verifyManagedIntent(intentTransaction(instruction.data,[0,1],2_000_000),proof),/The transaction is outside its validity window\./);
});

test('an uncertain managed-wallet payment cannot be sent twice',async()=>{
 const {ManagedPurchaseClient}=await import('../src/plot/managed-wallet.js');
 const state=new Map<string,string>();let sends=0;
 const store={getItem:async(k:string)=>state.get(k)??null,setItem:async(k:string,v:string)=>{state.set(k,v);},deleteItem:async(k:string)=>{state.delete(k);}};
 const api={request:async(path:string)=>path.endsWith('/prepare')?{recipient,lamports:'1000',expiresAt:new Date(Date.now()+60000).toISOString()}:{id:orderId,wallet,amount:'600'}};
 const client={sendPayment:async()=>{sends++;throw new Error('connection lost');},solana:{callProgram:async()=>({})}};
 const purchase=new ManagedPurchaseClient(store,api as never,'test',wallet,managed(client));
 await purchase.start('request-1','small');await purchase.quote();
 await assert.rejects(purchase.pay(),/connection lost/);
 await assert.rejects(purchase.pay(),/Prepare the purchase first\./);
 assert.equal(sends,1);assert.equal((await purchase.state())?.stage,'submitted');
});

test('PLOT package prices are exactly one USDC per thousand PLOT',async()=>{
 const {PLOT_PACKAGES}=await import('../src/plot/packages.js');
 assert.deepEqual(Object.values(PLOT_PACKAGES),[
  {plot:'1000',usdc:'1000000'}, {plot:'3000',usdc:'3000000'},
  {plot:'5000',usdc:'5000000'},
 ]);
});

test('each configured PLOT package is bound to the expected order amount',async()=>{
 const {ManagedPurchaseClient}=await import('../src/plot/managed-wallet.js');
 for(const [pack,amount] of [['plot-1000','1000'],['plot-3000','3000'],['plot-5000','5000']] as const){
  const state=new Map<string,string>();const store={getItem:async(k:string)=>state.get(k)??null,setItem:async(k:string,v:string)=>{state.set(k,v);},deleteItem:async(k:string)=>{state.delete(k);}};
  const api={request:async()=>({id:orderId,wallet,amount})};
  const client={sendPayment:async()=>({status:'success',hash:'x'}),solana:{callProgram:async()=>({})}};
  const purchase=new ManagedPurchaseClient(store,api as never,pack,wallet,managed(client),'USDC');
  const order=await purchase.start('request',pack);assert.equal(order.package,pack);assert.equal(order.stage,'pending');
 }
});

test('managed intent keeps its signature and retries registration without signing twice',async()=>{
 const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');
 const state=new Map<string,string>();let calls=0,submits=0;
 const store={getItem:async(k:string)=>state.get(k)??null,setItem:async(k:string,v:string)=>{state.set(k,v);},deleteItem:async(k:string)=>{state.delete(k);}};
 const api={request:async(path:string)=>{if(path.endsWith('/submit')){if(++submits===1)throw new Error('lost response');return {status:'confirmed'};}if(path.endsWith('/reconcile'))return {status:'confirmed'};return {id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+60000).toISOString()};}};
 const client={solana:{callProgram:async()=>{calls++;return {hash:'signature'};}},sendPayment:async()=>({})};
 const controller=new ManagedIntentClient(store,api as never,'test',wallet,managed(client),()=>{});
 await controller.start('key',{wallet,operation:'claim',parameters:{marketIdentity:'a'.repeat(64)}});
 await assert.rejects(controller.signAndSubmit(),/lost response/);
 assert.equal((await controller.state())?.signature,'signature');
 assert.equal((await controller.reconcile()).stage,'confirmed');assert.equal(calls,1);assert.equal(submits,2);
});

test('managed intent never re-signs after an uncertain provider call',async()=>{
 const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');const values=new Map<string,string>();let calls=0;
 const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);},deleteItem:async(k:string)=>{values.delete(k);}};
 const api={request:async(path:string)=>path.endsWith('/reconcile')?{status:'prepared'}:{id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+60000).toISOString()}};
 const client={solana:{callProgram:async()=>{calls++;throw new Error('response lost');}},sendPayment:async()=>({})};
 const intent=new ManagedIntentClient(store,api as never,'test',wallet,managed(client),()=>{});
 await intent.start('key',{wallet,operation:'claim',parameters:{marketIdentity:'a'.repeat(64)}});
 await assert.rejects(intent.signAndSubmit(),/response lost/);await assert.rejects(intent.signAndSubmit(),/Intent not prepared\./);
 assert.equal((await intent.reconcile()).stage,'submitting');await assert.rejects(intent.signAndSubmit(),/Intent not prepared\./);assert.equal(calls,1);
});

test('an expired unsigned managed intent is dropped instead of blocking new bets',async()=>{
 const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');const values=new Map<string,string>();let calls=0,expiresAt=Date.now()+60000;
 const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);},deleteItem:async(k:string)=>{values.delete(k);}};
 const api={request:async()=>({id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(expiresAt).toISOString(),status:'prepared'})};
 const client={solana:{callProgram:async()=>{calls++;return {hash:'signature'};}},sendPayment:async()=>({})};
 let intent=new ManagedIntentClient(store,api as never,'test',wallet,managed(client),()=>{});
 await intent.start('key',{wallet,operation:'claim',parameters:{marketIdentity:'a'.repeat(64)}});
 expiresAt=Date.now()-1000;
 intent=new ManagedIntentClient(store,api as never,'test',wallet,managed(client),()=>{});
 await assert.rejects(intent.signAndSubmit(),/expired before it was signed/);
 assert.equal((await intent.state())?.stage,'expired_absent');assert.equal(calls,0);
 expiresAt=Date.now()+60000;
 assert.equal((await intent.start('next',{wallet,operation:'claim',parameters:{marketIdentity:'a'.repeat(64)}})).state.stage,'prepared');
});

for(const [status,stage] of [['confirmed','confirmed'],['submitted','submitted'],[undefined,'submitted']] as const)
 test(`a managed bet is prepared once, announced when signed and ${stage} when the server answers ${status}`,async()=>{
  const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');const values=new Map<string,string>(),log:string[]=[];
  const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);},deleteItem:async(k:string)=>{values.delete(k);}};
  const api={request:async(path:string)=>{if(path.endsWith('/submit')){log.push('submit');return {signature:'signature',status};}log.push('prepare');return {id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+60000).toISOString()};}};
  const client={...managed({solana:{callProgram:async()=>{log.push('sign');return {hash:'signature'};}}}),prefetch:()=>{log.push('prefetch');}};
  const intent=new ManagedIntentClient(store,api as never,'test',wallet,client,()=>{});
  await intent.start('key',{wallet,operation:'claim',parameters:{marketIdentity:'a'.repeat(64)}});
  const state=await intent.signAndSubmit(signed=>{log.push(`signed:${signed.stage}`);assert.equal(JSON.parse([...values.values()][0]).signature,'signature');});
  assert.deepEqual(log,['prefetch','prepare','sign','signed:submitting','submit']);assert.equal(state.stage,stage);
 });

test('what the card showed is kept through every stage and after a reload',async()=>{
 const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');const values=new Map<string,string>();
 const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);},deleteItem:async(k:string)=>{values.delete(k);}};
 const api={request:async(path:string)=>path.endsWith('/submit')?{status:'submitted'}:path.endsWith('/reconcile')?{status:'submitted'}:{id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+60000).toISOString()}};
 const shown={marketId:'channel:rain',optionId:'yes',stakeBefore:'0',poolBefore:'300'};
 const stages:string[]=[];
 const intent=new ManagedIntentClient({...store,setItem:async(k:string,v:string)=>{const saved=JSON.parse(v);stages.push(saved.stage);assert.deepEqual(saved.shown,shown);await store.setItem(k,v);}},api as never,'test',wallet,managed({solana:{callProgram:async()=>({hash:'signature'})}}),()=>{});
 assert.deepEqual((await intent.start('key',{wallet,operation:'place_prediction',parameters:{marketIdentity:'a'.repeat(64),option:0,amount:'100',sequence:'0'}},shown)).state.shown,shown);
 assert.equal((await intent.signAndSubmit()).stage,'submitted');
 assert.deepEqual([...new Set(stages)],['preparing','prepared','submitting','submitted']);
 const reopened=new ManagedIntentClient(store,api as never,'test',wallet,managed({solana:{callProgram:async()=>({hash:'signature'})}}),()=>{});
 assert.deepEqual((await reopened.state())?.shown,shown);
 const reconciled=await reopened.reconcile();
 assert.equal(reconciled.stage,'submitted');assert.deepEqual(reconciled.shown,shown);
});

test('an instruction close to expiring is prepared again before signing',async()=>{
 const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');const values=new Map<string,string>();let prepares=0;
 const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);},deleteItem:async(k:string)=>{values.delete(k);}};
 const api={request:async(path:string)=>path.endsWith('/submit')?{status:'confirmed'}:(prepares++,{id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+20_000).toISOString()})};
 const intent=new ManagedIntentClient(store,api as never,'test',wallet,managed({solana:{callProgram:async()=>({hash:'signature'})}}),()=>{});
 await intent.start('key',{wallet,operation:'claim',parameters:{marketIdentity:'a'.repeat(64)}});await intent.signAndSubmit();
 assert.equal(prepares,2);
});

test('an unsigned managed intent is replaced by a new bet, a signed one still blocks',async()=>{
 const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');const values=new Map<string,string>();
 const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);},deleteItem:async(k:string)=>{values.delete(k);}};
 const api={request:async(path:string)=>{if(path.endsWith('/submit'))throw new Error('lost response');return {id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+60000).toISOString()};}};
 const client={solana:{callProgram:async()=>({hash:'signature'})},sendPayment:async()=>({})};
 const intent=new ManagedIntentClient(store,api as never,'test',wallet,managed(client),()=>{});
 const request={wallet,operation:'claim' as const,parameters:{marketIdentity:'a'.repeat(64)}};
 await intent.start('first',request);
 assert.equal((await intent.start('second',request)).state.key,'second');
 await assert.rejects(intent.signAndSubmit(),/lost response/);
 await assert.rejects(intent.start('third',request),/still being reconciled/);
});

test('managed intent validates legacy Solana messages whose instruction data is base58',async()=>{
 const bs58=(await import('bs58')).default;
 const tx=intentTransaction() as unknown as {transaction:{message:{instructions:{data:string|Uint8Array}[]}}};
 tx.transaction.message.instructions[0].data=bs58.encode(Buffer.from(instruction.data,'base64'));
 verifyManagedIntent(tx as unknown as VersionedTransactionResponse,proof);
 tx.transaction.message.instructions[0].data=bs58.encode(Buffer.from([9,9]));
 assert.throws(()=>verifyManagedIntent(tx as unknown as VersionedTransactionResponse,proof),/The arguments do not match\./);
});

function unsignedIntent(options:{lookup?:(ref:string)=>Promise<{sent:false}|{sent:true;hash?:string}>;expiresAt:number;state?:Record<string,unknown>}){
 return (async()=>{
  const {ManagedIntentClient}=await import('../src/plot/managed-wallet.js');const values=new Map<string,string>();
  const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);},deleteItem:async(k:string)=>{values.delete(k);}};
  values.set('plot.managed.intent.v1.test',JSON.stringify({key:'k',request:{wallet,operation:'claim',parameters:{marketIdentity:'a'.repeat(64)}},id:'intent',stage:'submitting',...options.state}));
  let submitted=false;
  const api={request:async(path:string)=>{if(path.endsWith('/submit')){submitted=true;return {status:'confirmed'};}return submitted?{status:'confirmed',signature:'4'.repeat(88),expiresAt:new Date(options.expiresAt).toISOString()}:{status:'prepared',signature:null,expiresAt:new Date(options.expiresAt).toISOString()};}};
  const client={...managed({solana:{callProgram:async()=>({hash:'x'})}}),lookup:options.lookup};
  return new ManagedIntentClient(store,api as never,'test',wallet,client,()=>{});
 })();
}

test('an unsigned intent the wallet provider never sent is marked failed instead of waiting forever',async()=>{
 const intent=await unsignedIntent({lookup:async()=>({sent:false}),expiresAt:Date.now()+60_000,state:{providerRef:'tx-1'}});
 assert.equal((await intent.reconcile()).stage,'failed');
});

test('an intent with an unknown submission outcome stays pending even after expiry',async()=>{
 const old=await unsignedIntent({expiresAt:Date.now()-10*60_000});assert.equal((await old.reconcile()).stage,'submitting');
 const recent=await unsignedIntent({expiresAt:Date.now()-30_000});assert.equal((await recent.reconcile()).stage,'submitting');
});

test('a provider lookup that finds the landed transaction registers its signature',async()=>{
 const intent=await unsignedIntent({lookup:async()=>({sent:true,hash:'4'.repeat(88)}),expiresAt:Date.now()+60_000,state:{providerRef:'tx-1'}});
 const state=await intent.reconcile();assert.equal(state.signature,'4'.repeat(88));assert.equal(state.stage,'confirmed');
});

async function rentHarness(options:{balance:number;floor?:number;grants?:{personal:string;global:string;grantsPersonal:number;grantsGlobal:number}}){
 const {ManagedIntents}=await import('../src/cloud/plot/managed-intents.js');
 const {Keypair,PublicKey,TransactionInstruction,Transaction}=await import('@solana/web3.js');
 const owner=Keypair.generate().publicKey.toBase58(),programKey=new PublicKey(program),payer=Keypair.generate();
 const sent:bigint[]=[],inserted:unknown[][]=[];
 let grant:Record<string,unknown>|undefined, failConfirmation=false, failBroadcast=false, landed=false;
 const query=async(sql:string,params:unknown[]=[])=>{
  if(sql.includes('FROM plot_managed_intents WHERE user_id'))return {rowCount:0,rows:[]};
  if(sql.startsWith('SELECT * FROM plot_managed_rent_grants'))return {rowCount:grant?1:0,rows:grant?[grant]:[]};
  if(sql.includes('FROM plot_managed_rent_grants')){const g=options.grants??{personal:'0',global:'0',grantsPersonal:0,grantsGlobal:0};return {rows:[{personal:g.personal,global:g.global,grants_personal:g.grantsPersonal,grants_global:g.grantsGlobal}]};}
  if(sql.startsWith('INSERT INTO plot_managed_rent_grants')){inserted.push(params);grant={wallet:params[1],lamports:params[2],signature:params[3],request_hash:params[5],transaction_bytes:params[6],blockhash:params[7],last_valid_block_height:params[8],status:'reserved'};return {rows:[grant]};}
  if(sql.startsWith('UPDATE plot_managed_rent_grants')){if(grant)grant.status='confirmed';return {rows:[]};}
  if(sql.includes('INSERT INTO plot_managed_intents'))return {rows:[{id:'intent',instruction:'AQ==',accounts:[],status:'prepared',expires_at:new Date(Date.now()+60000),program_id:program}]};
  return {rows:[]};
 };
 const pool={query,connect:async()=>({query,release:()=>{}})};
 const connection={
  getBalance:async()=>options.balance,getMinimumBalanceForRentExemption:async()=>options.floor??329600,
  getLatestBlockhash:async()=>({blockhash:'11111111111111111111111111111111',lastValidBlockHeight:1}),
  getSignatureStatuses:async()=>({value:[landed?{err:null,confirmationStatus:'confirmed'}:null]}),getBlockHeight:async()=>0,
  sendRawTransaction:async(raw:Buffer)=>{if(failBroadcast){failBroadcast=false;throw new Error('broadcast unavailable');}const tx=Transaction.from(raw);sent.push(tx.instructions[0].data.readBigUInt64LE(4));return '5'.repeat(88);},
  confirmTransaction:async()=>{landed=true;if(failConfirmation){failConfirmation=false;throw new Error('connection lost');}return {value:{err:null}};},
 };
 const build=async()=>({transaction:{instructions:[new TransactionInstruction({programId:programKey,keys:[{pubkey:new PublicKey(owner),isSigner:true,isWritable:true}],data:Buffer.from([1])})]},rentLamports:566500n,newAccounts:1,lastValidBlockHeight:1});
 const policy={maxRent:2_000_000n,maxPerUser:5_000_000n,maxGlobal:50_000_000n,maxAccountsPerUser:5,maxAccountsGlobal:50};
 const service=new ManagedIntents(pool as never,build as never,connection as never,programKey,undefined,{payer,policy});
 const prepare=()=>service.prepare({userId:'user',idempotencyKey:'key',wallet:owner,operation:'place_prediction',parameters:{marketIdentity:'a'.repeat(64),option:0,amount:'1',sequence:'0'}});
 return {prepare,sent,inserted,failNextConfirmation:()=>{failConfirmation=true;},failNextBroadcast:()=>{failBroadcast=true;}};
}

test('an empty managed wallet gets exactly the position rent plus the rent-exempt floor',async()=>{
 const h=await rentHarness({balance:0});await h.prepare();
 assert.deepEqual(h.sent,[566500n+329600n]);assert.equal(h.inserted.length,1);assert.equal(h.inserted[0][2],'896100');
});

test('a wallet that already covers the rent is not topped up, and a partial balance only gets the difference',async()=>{
 const covered=await rentHarness({balance:566500+329600});await covered.prepare();assert.deepEqual(covered.sent,[]);
 const partial=await rentHarness({balance:400000});await partial.prepare();assert.deepEqual(partial.sent,[566500n+329600n-400000n]);
});

test('rent top-ups stop at the sponsor per-user limit and nothing is sent',async()=>{
 const h=await rentHarness({balance:0,grants:{personal:'4800000',global:'4800000',grantsPersonal:1,grantsGlobal:1}});
 await assert.rejects(h.prepare(),/Sponsor rent limit reached/);assert.deepEqual(h.sent,[]);
});

test('a confirmed top-up is recovered after the confirmation response is lost',async()=>{
 const h=await rentHarness({balance:0});h.failNextConfirmation();
 await assert.rejects(h.prepare(),/connection lost/);
 await h.prepare();
 assert.equal(h.sent.length,1);assert.equal(h.inserted.length,1);
});

test('a reserved top-up is reused if broadcast fails',async()=>{
 const h=await rentHarness({balance:0});h.failNextBroadcast();
 await assert.rejects(h.prepare(),/broadcast unavailable/);
 await h.prepare();
 assert.equal(h.sent.length,1);assert.equal(h.inserted.length,1);
});

test('managed intent schema is installed transactionally in the sponsor pool',async()=>{
 const {initializeManagedIntents}=await import('../src/cloud/plot/managed-intents.js');
 const statements:string[]=[];let released=false;
 const client={query:async(sql:string)=>{statements.push(sql);},release:()=>{released=true;}};
 await initializeManagedIntents({connect:async()=>client} as never);
 assert.equal(statements[0],'BEGIN');assert.match(statements[1],/pg_advisory_xact_lock/);
 assert.match(statements[2],/CREATE TABLE IF NOT EXISTS plot_managed_intents/);assert.match(statements[3],/CREATE TABLE IF NOT EXISTS plot_managed_rent_grants/);assert.match(statements[4],/CREATE TABLE IF NOT EXISTS plot_byte_incentives/);assert.match(statements[5],/ALTER TABLE plot_byte_incentives ADD COLUMN IF NOT EXISTS candidate_signature/);assert.equal(statements[6],readFileSync('migrations/026-plot-managed-intents-wallet.sql','utf8'));assert.equal(statements[7],readFileSync('migrations/028-plot-managed-intents-blockhash.sql','utf8'));assert.equal(statements[8],'COMMIT');assert.equal(released,true);
});

test('sponsor schema failure rolls back and prevents a partial initialization',async()=>{
 const {initializeManagedIntents}=await import('../src/cloud/plot/managed-intents.js');
 const statements:string[]=[];let released=false;
 const client={query:async(sql:string)=>{statements.push(sql);if(sql.includes('CREATE TABLE'))throw new Error('schema unavailable');},release:()=>{released=true;}};
 await assert.rejects(initializeManagedIntents({connect:async()=>client} as never),/schema unavailable/);
 assert.equal(statements.at(-1),'ROLLBACK');assert.equal(released,true);
});

test('devnet purchases refuse a USDC mint different from the client mint',async()=>{
 const {devnetUsdcMint}=await import('../src/cloud/plot/runtime.js');
 const {USDC_DEVNET}=await import('../src/cloud/plot/usdc-payment.js');
 assert.equal(devnetUsdcMint(undefined),USDC_DEVNET);assert.equal(devnetUsdcMint(USDC_DEVNET),USDC_DEVNET);
 assert.throws(()=>devnetUsdcMint(Keypair.generate().publicKey.toBase58()),/Circle USDC/);
});
