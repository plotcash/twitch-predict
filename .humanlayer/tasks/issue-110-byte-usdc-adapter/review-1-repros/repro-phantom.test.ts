import {test} from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {BYTE_PROVIDER_ID,BYTE_USDC_MINT,buildPlaceBetToken} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/markets/byte/program.js';
import {PhantomInstructionClient} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/plot/phantom-instruction-client.js';
import {PlotClientController} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/plot/client-controller.js';
import type {PlotAuthenticatedTransport} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/plot/plot-account-client.js';
import type {ManagedInstruction} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/plot/managed-wallet.js';

const keypair=Keypair.generate(),wallet=keypair.publicKey.toBase58();
const marketAccount=Keypair.generate().publicKey.toBase58();
const blockhash=Keypair.generate().publicKey.toBase58();
const BYTE_INTENTS=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/managed-intents`;

function placeBet(overrides:Partial<{option:number;amount:bigint;nonce:bigint}>={}):ManagedInstruction{
 const ix=buildPlaceBetToken({market:marketAccount,bettor:wallet,option:0,amount:500_000n,nonce:2n,minWeight:0n,...overrides});
 return {programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')};
}

function transport(){
 const calls:{method:string;path:string;body:unknown}[]=[];
 const api:PlotAuthenticatedTransport={async request(path,init){
  const method=init.method??'GET',body=typeof init.body==='string'?JSON.parse(init.body):undefined;
  calls.push({method,path,body});
  if(path==='/api/managed-wallet/blockhash'&&method==='GET')return {blockhash,lastValidBlockHeight:100};
  if(path===`${BYTE_INTENTS}/intent-1/broadcast`&&method==='POST')return {signature:'server-signature'};
  throw new Error(`unexpected ${method} ${path}`);
 }};
 return {calls,api};
}

const keypairSigner=(change?:(tx:Transaction)=>Transaction)=>{
 const seen:Transaction[]=[];
 return {seen,signer:{async signTransaction(tx:Transaction){seen.push(tx);const out=change?change(tx):tx;if(!change)out.sign(keypair);return out;}}};
};

test('signs the instruction with the wallet as fee payer and broadcasts it after onPrepared',async()=>{
 const {calls,api}=transport(),{seen,signer}=keypairSigner();
 const client=new PhantomInstructionClient(signer,api,wallet);
 const order:string[]=[];
 const outcome=await client.executeInstructions([placeBet()],{idempotencyKey:'plot-intent-intent-1',onPrepared:ref=>{order.push(`prepared:${ref}`);assert.ok(!calls.some(c=>c.method==='POST'));}});
 assert.equal(seen.length,1);
 const tx=seen[0];
 assert.equal(tx.feePayer?.toBase58(),wallet);
 assert.equal(tx.recentBlockhash,blockhash);
 assert.equal(tx.instructions.length,1);
 const sig=bs58.encode(tx.signature!);
 assert.deepEqual(order,[`prepared:${sig}`]);
 assert.deepEqual(outcome,{hash:sig});
 assert.deepEqual(calls.map(c=>`${c.method} ${c.path}`),['GET /api/managed-wallet/blockhash',`POST ${BYTE_INTENTS}/intent-1/broadcast`]);
 const sent=Transaction.from(Buffer.from((calls[1].body as {transaction:string}).transaction,'base64'));
 assert.ok(sent.verifySignatures());
 assert.equal(sent.feePayer?.toBase58(),wallet);
 assert.equal(bs58.encode(sent.signature!),sig);
});

for(const [name,change] of [
 ['another instruction',(tx:Transaction)=>{const other=new Transaction({feePayer:tx.feePayer,recentBlockhash:tx.recentBlockhash});const ix=placeBet({amount:600_000n});other.add({programId:tx.instructions[0].programId,keys:tx.instructions[0].keys,data:Buffer.from(ix.data,'base64')});other.sign(keypair);return other;}],
 ['an extra instruction',(tx:Transaction)=>{tx.add(SystemProgram.transfer({fromPubkey:keypair.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1}));tx.sign(keypair);return tx;}],
 ['no signature',(tx:Transaction)=>tx],
 ['another signer',(tx:Transaction)=>{const other=Keypair.generate();tx.signatures=[{publicKey:other.publicKey,signature:null}];tx.feePayer=other.publicKey;tx.sign(other);return tx;}],
] as const){
 test(`a signed transaction with ${name} is never broadcast`,async()=>{
  const {calls,api}=transport(),{signer}=keypairSigner(change);
  const client=new PhantomInstructionClient(signer,api,wallet);
  let prepared=false;
  await assert.rejects(()=>client.executeInstructions([placeBet()],{idempotencyKey:'plot-intent-intent-1',onPrepared:()=>{prepared=true;}}));
  assert.equal(prepared,false);
  assert.ok(!calls.some(c=>c.method==='POST'));
 });
}

test('a malformed idempotency key never reaches the signer',async()=>{
 const {calls,api}=transport(),{seen,signer}=keypairSigner();
 await assert.rejects(()=>new PhantomInstructionClient(signer,api,wallet).executeInstructions([placeBet()],{idempotencyKey:'intent-1'}));
 assert.equal(seen.length,0);
 assert.ok(!calls.some(c=>c.method==='POST'));
});

test('lookup reports the operation as sent with its signature',async()=>{
 const {api}=transport(),{signer}=keypairSigner();
 assert.deepEqual(await new PhantomInstructionClient(signer,api,wallet).lookup('sig-1'),{sent:true,hash:'sig-1'});
});

test('REPRO broadcast rejected',async()=>{
 const future=new Date(Date.now()+3_600_000).toISOString();
 const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
 const byteMarket={id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future,providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue};
 const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
 const byteAccount={wallet,balance:'20000000',readStatus:'finalized',positions:[{marketId:byteMarket.id,optionId:'yes',optionIndex:0,sequence:'2',stake:'300000',payout:null,claimed:false,chainStatus:'open'}]};
 const calls:{method:string;path:string;body:unknown}[]=[];
 const values=new Map<string,string>();
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body):undefined;
  calls.push({method,path,body});
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets')return json({markets:[byteMarket]});
  if(path==='/api/plot/v1/account')return json({wallet,balance:'0',readStatus:'finalized',positions:[]});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json(byteAccount);
  if(path==='/api/managed-wallet/blockhash')return json({blockhash,lastValidBlockHeight:100});
  if(path===BYTE_INTENTS&&method==='POST')return json({id:'intent-1',status:'prepared',expiresAt:future,instruction:placeBet()});
  if(path===`${BYTE_INTENTS}/intent-1/broadcast`)return json({error:'The signed transaction does not match the prepared bet.'},422);
  if(path===`${BYTE_INTENTS}/intent-1/submit`)return json({error:'Operation pending verification or unavailable'},409);
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signed:Transaction[]=[];
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);signed.push(tx);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),signer});
 await controller.refresh();
 assert.equal(controller.predictionAvailable(byteMarket.id),true);
 await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'});
 await controller.signAndSubmitIntent().catch(e=>console.log('SIGN ERR',e.message)); for(let i=0;i<3;i++){await controller.reconcileIntent().catch(e=>console.log('RECONCILE ERR',e.message));} const s=controller.snapshot(); await controller.refresh(); const r=controller.snapshot(); console.log('STORED',[...values.values()].map(v=>JSON.parse(v).stage).join(','),'AFTER REFRESH',r.intent?.stage); console.log('STAGE',s.intent?.stage,'canBet',controller.predictionAvailable(byteMarket.id)); return;
 assert.equal(signed.length,1);
 const sig=bs58.encode(signed[0].signature!);
 const posts=calls.filter(c=>c.method==='POST').map(c=>c.path);
 assert.deepEqual(posts,[BYTE_INTENTS,`${BYTE_INTENTS}/intent-1/broadcast`,`${BYTE_INTENTS}/intent-1/submit`]);
 assert.deepEqual(calls.find(c=>c.path.endsWith('/submit'))?.body,{signature:sig});
 assert.equal(done.intent?.stage,'confirmed');
});
