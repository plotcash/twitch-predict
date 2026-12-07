import {test} from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {BYTE_PROVIDER_ID,BYTE_USDC_MINT,buildPlaceBetToken} from '../src/markets/byte/program.js';
import {PhantomInstructionClient} from '../src/plot/phantom-instruction-client.js';
import {BYTE_INCENTIVES_PATH,buildByteIncentiveTransfer} from '../src/markets/byte/incentive.js';
import {PlotClientController} from '../src/plot/client-controller.js';
import type {PlotAuthenticatedTransport} from '../src/plot/plot-account-client.js';
import {NotSubmittedError,type ManagedInstruction,type ManagedWalletClient} from '../src/plot/managed-wallet.js';

const keypair=Keypair.generate(),wallet=keypair.publicKey.toBase58();
const marketAccount=Keypair.generate().publicKey.toBase58();
const blockhash=Keypair.generate().publicKey.toBase58();
const BYTE_INTENTS=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/managed-intents`;

function placeBet(overrides:Partial<{option:number;amount:bigint;nonce:bigint}>={}):ManagedInstruction{
 const ix=buildPlaceBetToken({market:marketAccount,bettor:wallet,option:0,amount:500_000n,nonce:2n,minWeight:0n,...overrides});
 return {programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')};
}

const NOT_PLACED='Your last bet was not placed and your balance was not charged. You can try again.';

function transport(broadcastError?:Error){
 const calls:{method:string;path:string;body:unknown}[]=[];
 const api:PlotAuthenticatedTransport={async request(path,init){
  const method=init.method??'GET',body=typeof init.body==='string'?JSON.parse(init.body):undefined;
  calls.push({method,path,body});
  if(path==='/api/managed-wallet/blockhash'&&method==='GET')return {blockhash,lastValidBlockHeight:100};
  if(path===`${BYTE_INTENTS}/intent-1/broadcast`&&method==='POST'){if(broadcastError)throw broadcastError;return {signature:'server-signature'};}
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

// plotTransport reports a non-2xx response as `PLOT request pending or rejected (<status>).`
for(const status of [400,401,403,404,422,429])test(`a broadcast the server refuses with ${status} proves nothing was sent`,async()=>{
 const {api}=transport(new Error(`PLOT request pending or rejected (${status}).`)),{signer}=keypairSigner();
 let prepared=false;
 await assert.rejects(new PhantomInstructionClient(signer,api,wallet).executeInstructions([placeBet()],{idempotencyKey:'plot-intent-intent-1',onPrepared:()=>{prepared=true;}}),
  (error:Error)=>error instanceof NotSubmittedError&&error.message===NOT_PLACED);
 assert.equal(prepared,true);
});

// 409 is also how the server answers an operation it cannot verify; 5xx and network errors prove nothing either.
for(const error of [new Error('PLOT request pending or rejected (409).'),new Error('PLOT request pending or rejected (503).'),new TypeError('fetch failed')])test(`a broadcast that fails with "${error.message}" stays unknown`,async()=>{
 const {api}=transport(error),{signer}=keypairSigner();
 await assert.rejects(new PhantomInstructionClient(signer,api,wallet).executeInstructions([placeBet()],{idempotencyKey:'plot-intent-intent-1'}),
  (thrown:Error)=>thrown===error&&!(thrown instanceof NotSubmittedError));
});

test('lookup reports the operation as sent with its signature',async()=>{
 const {api}=transport(),{signer}=keypairSigner();
 assert.deepEqual(await new PhantomInstructionClient(signer,api,wallet).lookup('sig-1'),{sent:true,hash:'sig-1'});
});

test('the controller bets on a Byte market with a browser signer through this client',async()=>{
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
  if(path===`${BYTE_INTENTS}/intent-1/broadcast`)return json({signature:'ok'});
  if(path===`${BYTE_INTENTS}/intent-1/submit`)return json({status:'confirmed'});
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signed:Transaction[]=[];
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);signed.push(tx);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),signer});
 await controller.refresh();
 assert.equal(controller.predictionAvailable(byteMarket.id),true);
 await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'});
 const done=await controller.signAndSubmitIntent();
 assert.equal(signed.length,1);
 const sig=bs58.encode(signed[0].signature!);
 const posts=calls.filter(c=>c.method==='POST').map(c=>c.path);
 assert.deepEqual(posts,[BYTE_INTENTS,`${BYTE_INTENTS}/intent-1/broadcast`,`${BYTE_INTENTS}/intent-1/submit`]);
 assert.deepEqual(calls.find(c=>c.path.endsWith('/submit'))?.body,{signature:sig});
 assert.equal(done.intent?.stage,'confirmed');
});

// CA-9/DQ2: Phantom bets on Byte through ManagedIntentClient too, but only a managed wallet's verified bet shows before it finalizes.
for(const managed of [false,true])test(`a Byte bet verified at confirmed ${managed?'shows':'does not show'} as pending with ${managed?'a managed wallet':'Phantom'}`,async()=>{
 const future=new Date(Date.now()+3_600_000).toISOString();
 const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
 const byteMarket={id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future,providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue};
 const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
 const byteAccount={wallet,balance:'20000000',readStatus:'finalized',positions:[{marketId:byteMarket.id,optionId:'yes',optionIndex:0,sequence:'2',stake:'300000',payout:null,claimed:false,chainStatus:'open'}]};
 const values=new Map<string,string>();
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets')return json({markets:[byteMarket]});
  if(path==='/api/plot/v1/account')return json({wallet,balance:'0',readStatus:'finalized',positions:[]});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json(byteAccount);
  if(path==='/api/managed-wallet/blockhash')return json({blockhash,lastValidBlockHeight:100});
  if(path===BYTE_INTENTS&&method==='POST')return json({id:'intent-1',status:'prepared',expiresAt:future,instruction:placeBet()});
  if(path===`${BYTE_INTENTS}/intent-1/broadcast`)return json({signature:'ok'});
  // Verified at confirmed, not finalized yet.
  if(path===`${BYTE_INTENTS}/intent-1/submit`)return json({status:'submitted'});
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);return tx;}};
 const client:ManagedWalletClient={providerName:'Test wallet',async executeInstructions(_instructions,{onPrepared}){await onPrepared?.('provider-ref');return {hash:'signature-1'};},async pay(){throw new Error('unused');}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),...managed?{client}:{signer}});
 await controller.refresh();
 await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'});
 const after=await controller.signAndSubmitIntent();
 assert.equal(after.intent?.stage,'submitted');
 const saved=[...values].find(([key])=>key.startsWith('plot.managed.intent.v1.')&&key.endsWith(`.${BYTE_PROVIDER_ID}`));
 assert.ok(saved,'the Byte lane saved its operation');
 const position=after.accounts[BYTE_PROVIDER_ID]?.positions.find(p=>p.marketId===byteMarket.id);
 const pool=after.markets.find(m=>m.id===byteMarket.id)?.options.find(o=>o.id==='yes')?.stake;
 if(managed){
  assert.deepEqual(JSON.parse(saved[1]).shown,{marketId:byteMarket.id,optionId:'yes',stakeBefore:'300000',poolBefore:'2000000'});
  assert.deepEqual([position?.stake,position?.pending,pool],['800000',true,'2500000']);
 }else{
  assert.equal('shown' in JSON.parse(saved[1]),false,'Phantom saves no shown bet');
  assert.deepEqual([position?.stake,position?.pending,pool],['300000',undefined,'2000000'],'the card keeps what was read');
 }
});

test('the controller frees the Byte lane when the server refuses the broadcast',async()=>{
 const future=new Date(Date.now()+3_600_000).toISOString();
 const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
 const byteMarket={id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future,providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue};
 const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
 const byteAccount={wallet,balance:'20000000',readStatus:'finalized',positions:[{marketId:byteMarket.id,optionId:'yes',optionIndex:0,sequence:'2',stake:'300000',payout:null,claimed:false,chainStatus:'open'}]};
 const calls:{method:string;path:string}[]=[];
 const values=new Map<string,string>();
 let ids=0;
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  calls.push({method,path});
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets')return json({markets:[byteMarket]});
  if(path==='/api/plot/v1/account')return json({wallet,balance:'0',readStatus:'finalized',positions:[]});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json(byteAccount);
  if(path==='/api/managed-wallet/blockhash')return json({blockhash,lastValidBlockHeight:100});
  if(path===BYTE_INTENTS&&method==='POST')return json({id:`intent-${++ids}`,status:'prepared',expiresAt:future,instruction:placeBet()});
  // Preflight failed (6004/6007/6016, balance): nothing reached the network.
  if(path.endsWith('/broadcast'))return json({error:'The network rejected this bet.',code:'preflight_rejected'},422);
  return json({error:'Operation pending verification or unavailable'},409);
 }) as typeof fetch;
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>`key-${ids}`,fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),signer});
 await controller.refresh();
 await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'});
 await assert.rejects(controller.signAndSubmitIntent(),(error:Error)=>error instanceof NotSubmittedError&&error.message===NOT_PLACED);
 assert.equal(controller.snapshot().intent?.stage,'prepared');
 assert.ok(!calls.some(c=>c.path.endsWith('/submit')),'nothing to submit');
 assert.equal((await controller.refresh()).intent?.stage,'prepared');
 assert.equal(controller.predictionAvailable(byteMarket.id),true);
 // The viewer can bet again right away.
 assert.equal((await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'})).intent?.stage,'prepared');
});

test('a Byte bet that landed but failed on-chain ends failed and frees the lane, even after a refused submit',async()=>{
 const future=new Date(Date.now()+3_600_000).toISOString();
 const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
 const byteMarket={id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future,providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue};
 const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
 const byteAccount={wallet,balance:'20000000',readStatus:'finalized',positions:[{marketId:byteMarket.id,optionId:'yes',optionIndex:0,sequence:'2',stake:'300000',payout:null,claimed:false,chainStatus:'open'}]};
 const calls:{method:string;path:string;body:unknown}[]=[];
 const values=new Map<string,string>();
 // Until the server learns the failure it cannot verify the signature (409); then it answers `failed`.
 let known=false,ids=0;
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
  if(path===BYTE_INTENTS&&method==='POST')return json({id:`intent-${++ids}`,status:'prepared',expiresAt:future,instruction:placeBet()});
  if(path===`${BYTE_INTENTS}/intent-1/broadcast`)return json({signature:'ok'});
  if(path===`${BYTE_INTENTS}/intent-1/submit`)return known?json({signature:body.signature,status:'failed'}):json({error:'Operation pending verification or unavailable'},409);
  if(path===`${BYTE_INTENTS}/intent-1/reconcile`)return json({id:'intent-1',status:known?'failed':'prepared',signature:null,expiresAt:future});
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>`key-${ids}`,fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),signer});
 await controller.refresh();
 await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'});
 await assert.rejects(controller.signAndSubmitIntent());
 const pending=controller.snapshot().intent;
 assert.equal(pending?.stage,'submitting');
 assert.ok(pending?.signature);
 await assert.rejects(controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'}),/still being reconciled/);

 known=true;
 const failed=await controller.reconcileIntent();
 assert.equal(failed.intent?.stage,'failed');
 assert.deepEqual(calls.filter(c=>c.path===`${BYTE_INTENTS}/intent-1/submit`).map(c=>c.body),[{signature:pending.signature},{signature:pending.signature}],'the same signature, never another');
 assert.equal(controller.predictionAvailable(byteMarket.id),true);
 assert.equal((await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'})).intent?.id,'intent-2');
});

test('a Byte submit that answers failed is reconciled to failed, never to placed',async()=>{
 const future=new Date(Date.now()+3_600_000).toISOString();
 const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
 const byteMarket={id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future,providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue};
 const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
 const byteAccount={wallet,balance:'20000000',readStatus:'finalized',positions:[{marketId:byteMarket.id,optionId:'yes',optionIndex:0,sequence:'2',stake:'300000',payout:null,claimed:false,chainStatus:'open'}]};
 const values=new Map<string,string>();
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body):undefined;
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets')return json({markets:[byteMarket]});
  if(path==='/api/plot/v1/account')return json({wallet,balance:'0',readStatus:'finalized',positions:[]});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json(byteAccount);
  if(path==='/api/managed-wallet/blockhash')return json({blockhash,lastValidBlockHeight:100});
  if(path===BYTE_INTENTS&&method==='POST')return json({id:'intent-1',status:'prepared',expiresAt:future,instruction:placeBet()});
  if(path===`${BYTE_INTENTS}/intent-1/broadcast`)return json({signature:'ok'});
  if(path===`${BYTE_INTENTS}/intent-1/submit`)return json({signature:body.signature,status:'failed'});
  if(path===`${BYTE_INTENTS}/intent-1/reconcile`)return json({id:'intent-1',status:'failed',signature:body?.signature??null,expiresAt:future});
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),signer});
 await controller.refresh();
 await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'});
 // Still pending, so the market panel keeps reconciling and then shows "Your last bet was not placed…".
 assert.notEqual((await controller.signAndSubmitIntent()).intent?.stage,'confirmed');
 assert.equal((await controller.reconcileIntent()).intent?.stage,'failed');
 assert.equal(controller.predictionAvailable(byteMarket.id),true);
});

test('PhantomInstructionClient posts to the incentive path it was built with: a bounty broadcasts on the incentive route',async()=>{
 const future=new Date(Date.now()+3_600_000).toISOString();
 const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
 const incentives={canAdd:true,backedOutcomeId:'yes',options:[{outcomeId:'yes',amount:'0',backers:null},{outcomeId:'no',amount:'0',backers:null}]};
 const byteMarket={id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future,providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue,incentives};
 const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
 const ix=buildByteIncentiveTransfer({wallet,units:1_000_000n});
 const instruction={programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')};
 const calls:{method:string;path:string}[]=[];
 const values=new Map<string,string>();
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  calls.push({method,path});
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets')return json({markets:[byteMarket]});
  if(path==='/api/plot/v1/account')return json({wallet,balance:'0',readStatus:'finalized',positions:[]});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json({wallet,balance:'20000000',readStatus:'finalized',positions:[]});
  if(path==='/api/managed-wallet/blockhash')return json({blockhash,lastValidBlockHeight:100});
  if(path===BYTE_INCENTIVES_PATH&&method==='POST')return json({id:'bounty-1',status:'prepared',expiresAt:new Date(Date.now()+120_000).toISOString(),instruction});
  if(path===`${BYTE_INCENTIVES_PATH}/bounty-1/broadcast`)return json({signature:'ok'});
  if(path===`${BYTE_INCENTIVES_PATH}/bounty-1/submit`)return json({status:'submitted',registration:'registered'});
  if(path===`${BYTE_INCENTIVES_PATH}/bounty-1`)return json({id:'bounty-1',status:'submitted',signature:null,expiresAt:future,registration:'registered'});
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signed:Transaction[]=[];
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);signed.push(tx);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),signer});
 await controller.refresh();
 assert.deepEqual(await controller.addIncentive({marketId:byteMarket.id,outcomeId:'yes',amount:'1000000'}),{registration:'registered'});
 assert.equal(signed.length,1);
 assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>c.path),[BYTE_INCENTIVES_PATH,`${BYTE_INCENTIVES_PATH}/bounty-1/broadcast`,`${BYTE_INCENTIVES_PATH}/bounty-1/submit`]);
 assert.ok(!calls.some(c=>c.path.startsWith(BYTE_INTENTS)));
});

test('a bounty broadcast the server refuses says the bounty was not added, never the bet copy',async()=>{
 const future=new Date(Date.now()+3_600_000).toISOString();
 const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
 const incentives={canAdd:true,backedOutcomeId:'yes',options:[{outcomeId:'yes',amount:'0',backers:null},{outcomeId:'no',amount:'0',backers:null}]};
 const byteMarket={id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future,providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue,incentives};
 const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
 const ix=buildByteIncentiveTransfer({wallet,units:1_000_000n});
 const instruction={programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')};
 const values=new Map<string,string>();
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets')return json({markets:[byteMarket]});
  if(path==='/api/plot/v1/account')return json({wallet,balance:'0',readStatus:'finalized',positions:[]});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json({wallet,balance:'20000000',readStatus:'finalized',positions:[]});
  if(path==='/api/managed-wallet/blockhash')return json({blockhash,lastValidBlockHeight:100});
  if(path===BYTE_INCENTIVES_PATH&&method==='POST')return json({id:'bounty-1',status:'prepared',expiresAt:new Date(Date.now()+120_000).toISOString(),instruction});
  if(path===`${BYTE_INCENTIVES_PATH}/bounty-1/broadcast`)return json({error:'The network rejected this bounty. Nothing was charged.',code:'preflight_rejected'},422);
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signer={async connect(){return {publicKey:keypair.publicKey};},async signMessage():Promise<Uint8Array>{throw new Error('unused');},async signTransaction(tx:Transaction){tx.sign(keypair);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 await controller.loginWithSession({wallet,token:'ab'.repeat(32),signer});
 await controller.refresh();
 await assert.rejects(controller.addIncentive({marketId:byteMarket.id,outcomeId:'yes',amount:'1000000'}),{message:'Your bounty was not added. Nothing was charged; you can try again.'});
 assert.equal(await controller.incentiveStatus(),null,'nothing was sent, so nothing is pending');
});
