import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,type Transaction} from '@solana/web3.js';
import {BYTE_INCENTIVES_PATH,buildByteIncentiveTransfer} from '../src/markets/byte/incentive.js';
import {BYTE_PROVIDER_ID,BYTE_USDC_MINT} from '../src/markets/byte/program.js';
import {PlotClientController} from '../src/plot/client-controller.js';
import type {ManagedInstruction,ManagedWalletClient} from '../src/plot/managed-wallet.js';

const owner=Keypair.generate(),wallet=owner.publicKey.toBase58();
const venueAccount=Keypair.generate().publicKey.toBase58();
const future=()=>new Date(Date.now()+3_600_000).toISOString();
const PREPARE_FAILED='Could not prepare your bounty. Nothing was charged.';
const BYTE_INTENTS=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/managed-intents`;

function byteMarket(fields:Record<string,unknown>={}){
 return {id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',
  options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],
  twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,closesAt:future(),timeoutAt:future(),
  providerId:BYTE_PROVIDER_ID,asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},venue:{by:'Byte',account:venueAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'},
  incentives:{canAdd:true,backedOutcomeId:'yes',options:[{outcomeId:'yes',amount:'3000000',backers:2},{outcomeId:'no',amount:'0',backers:0}]},...fields};
}
const transfer=(units:bigint):ManagedInstruction=>{
 const ix=buildByteIncentiveTransfer({wallet,units});
 return {programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')};
};

type Server={
 market:Record<string,unknown>;
 /** Reply of the prepare route: the exact transfer by default. */
 prepare?:{status:number;code?:string}|'tamper';
 /** Status the submit route answers instead, such as 409 while the transfer is not confirmed yet. */
 submit?:{status:number};
 /** Status the Phantom broadcast route answers instead of sending, such as a 409 or 5xx whose outcome is unknown. */
 broadcast?:{status:number};
 quote?:{status:number}|Record<string,unknown>;
 /** Status reconcile reports, and registration the intent reports. */
 reconcile?:string;
 status?:string;
 registration?:string;
};
function setup(server:Server,options:{signer?:boolean;readOnly?:boolean}={}){
 const calls:{method:string;path:string;body:unknown;key?:string|null}[]=[];
 const values=new Map<string,string>();
 const signed:ManagedInstruction[][]=[];
 let ids=0;
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body):undefined;
  calls.push({method,path,body,key:new Headers(init?.headers).get('Idempotency-Key')});
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json({id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:venueAccount,mint:Keypair.generate().publicKey.toBase58()});
  if(path==='/api/plot/v1/markets')return json({markets:[server.market]});
  if(path==='/api/plot/v1/account')return json({wallet,balance:'0',readStatus:'finalized',positions:[]});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json({wallet,balance:'20000000',readStatus:'finalized',positions:[]});
  if(path.startsWith('/api/plot/v1/markets/b1/p1/incentive-quote')){
   const quote=server.quote??{outcomeId:'yes',open:true,minUnits:'1000000',maxUnits:'50000000',deadline:future()};
   return typeof quote.status==='number'?json({error:'x'},quote.status):json(quote);
  }
  if(path===BYTE_INCENTIVES_PATH&&method==='POST'){
   if(server.prepare&&server.prepare!=='tamper')return json({error:'x',...server.prepare.code?{code:server.prepare.code}:{}},server.prepare.status);
   const units=BigInt(body.parameters.amount)+(server.prepare==='tamper'?1n:0n);
   return json({id:`bounty-${++ids}`,status:'prepared',expiresAt:new Date(Date.now()+120_000).toISOString(),instruction:transfer(units)});
  }
  if(path==='/api/managed-wallet/blockhash')return json({blockhash:Keypair.generate().publicKey.toBase58()});
  const intent=new RegExp(`^${BYTE_INCENTIVES_PATH}/([^/]+)(/submit|/reconcile|/broadcast)?$`).exec(path);
  if(intent?.[2]==='/broadcast')return server.broadcast?json({error:'Operation pending verification or unavailable'},server.broadcast.status):json({signature:'3'.repeat(88)});
  if(intent?.[2]==='/submit'&&server.submit)return json({error:'Operation pending verification or unavailable'},server.submit.status);
  if(intent?.[2]==='/submit')return json({signature:body.signature,status:'submitted',registration:server.registration??'registered'});
  if(intent?.[2]==='/reconcile')return json({id:intent[1],status:server.reconcile??'confirmed',signature:'3'.repeat(88),expiresAt:future(),registration:server.registration??'registered'});
  if(intent&&method==='GET')return json({id:intent[1],status:server.status??'confirmed',signature:'3'.repeat(88),expiresAt:future(),registration:server.registration??'registered'});
  return json({error:'not found'},404);
 }) as typeof fetch;
 const client:ManagedWalletClient={providerName:'Test wallet',async executeInstructions(list,{onPrepared}){signed.push(list);await onPrepared?.('provider-tx');return {hash:'3'.repeat(88)};},pay:async()=>({})};
 /** Phantom: signs the transfer itself and the server broadcasts it. */
 const signer={connect:async()=>({publicKey:owner.publicKey}),signMessage:async()=>new Uint8Array(64),signTransaction:async(tx:Transaction)=>{tx.partialSign(owner);return tx;}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>`key-${ids}`,fetchImpl});
 const login=()=>controller.loginWithSession({wallet,token:'ab'.repeat(32),...options.readOnly?{}:options.signer?{signer}:{client}}).then(()=>controller.refresh());
 return {controller,calls,values,signed,login};
}

test('a bounty prepares on the incentive path, signs the exact transfer once and reports its registration, apart from bets',async()=>{
 const {controller,calls,values,signed,login}=setup({market:byteMarket()});
 await login();
 assert.equal(controller.incentiveAvailable('b1:p1'),true);
 let onSigned=0;
 const result=await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'},()=>{onSigned++;});
 assert.deepEqual(result,{registration:'registered'});
 assert.equal(onSigned,1);
 assert.equal(signed.length,1);
 assert.deepEqual(signed[0],[transfer(2_000_000n)]);
 const prepare=calls.find(c=>c.path===BYTE_INCENTIVES_PATH)!;
 assert.deepEqual(prepare.body,{wallet,operation:'add_incentive',parameters:{marketIdentity:'cd'.repeat(32),option:0,amount:'2000000'}});
 assert.ok(prepare.key);
 assert.ok(calls.some(c=>c.method==='POST'&&c.path===`${BYTE_INCENTIVES_PATH}/bounty-1/submit`));
 assert.ok(calls.some(c=>c.method==='GET'&&c.path===`${BYTE_INCENTIVES_PATH}/bounty-1`));
 assert.ok(!calls.some(c=>c.path.startsWith(BYTE_INTENTS)),'never on the bet path');
 // Its own saved state, never the bet operation.
 const key=[...values.keys()].find(k=>k.startsWith('plot.managed.intent.v1.')&&k.endsWith(`.${BYTE_PROVIDER_ID}.incentive`));
 assert.ok(key,'stored under <scope>.byte-usdc-devnet.incentive');
 assert.equal(JSON.parse(values.get(key)!).request.operation,'add_incentive');
 assert.equal(controller.snapshot().intent,null);
 assert.equal(controller.predictionAvailable('b1:p1'),true);
});

for(const registration of ['pending','rejected'] as const)test(`registration ${registration} is reported as is`,async()=>{
 const {controller,login}=setup({market:byteMarket(),registration});
 await login();
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{registration});
});

test('a transfer that failed on-chain reports failed',async()=>{
 const {controller,login}=setup({market:byteMarket(),status:'failed',registration:'prepared'});
 await login();
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{registration:'failed'});
});

test('Invalid Byte bounty: a transfer that differs from the request is never signed',async()=>{
 const {controller,signed,calls,login}=setup({market:byteMarket(),prepare:'tamper'});
 await login();
 await assert.rejects(controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{message:PREPARE_FAILED});
 assert.equal(signed.length,0);
 assert.ok(!calls.some(c=>c.path.endsWith('/submit')));
});

for(const [status,message] of [[409,'Bounties are closed for this market.'],[422,PREPARE_FAILED],[503,'Byte is unavailable. Nothing was charged.']] as const)test(`prepare ${status} says "${message}" and signs nothing`,async()=>{
 const {controller,signed,login}=setup({market:byteMarket(),prepare:{status}});
 await login();
 await assert.rejects(controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{message});
 assert.equal(signed.length,0);
});

for(const [status,code,message] of [[409,'market_closed','Bounties are closed for this market.'],[409,'incentives_closed','Bounties are closed for this market.'],[409,'idempotency_conflict',PREPARE_FAILED],
 [503,'incentives_paused','Bounties are paused. Nothing was charged.'],[503,'byte_unavailable','Byte is unavailable. Nothing was charged.']] as const)test(`prepare ${status} ${code} says "${message}"`,async()=>{
 const {controller,signed,login}=setup({market:byteMarket(),prepare:{status,code}});
 await login();
 await assert.rejects(controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{message});
 assert.equal(signed.length,0);
});

test('a signed bounty whose submit failed is reconciled later and reports how Byte registered it',async()=>{
 const server:Server={market:byteMarket(),submit:{status:409},status:'prepared',registration:'prepared'};
 const {controller,calls,login}=setup(server);
 await login();
 assert.equal(await controller.incentiveStatus(),null,'nothing signed yet');
 // The transfer was sent but had not confirmed when the client submitted it.
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{registration:'pending'});
 const pending={marketId:'b1:p1',outcomeId:'yes',amount:'2000000'};
 assert.deepEqual(await controller.incentiveStatus(),{...pending,registration:'prepared'});
 // It confirms: the same signature is submitted again and Byte records it.
 delete server.submit;server.status='confirmed';server.registration='registered';
 assert.deepEqual(await controller.incentiveStatus(),{...pending,registration:'registered'});
 const submits=calls.filter(c=>c.path===`${BYTE_INCENTIVES_PATH}/bounty-1/submit`).map(c=>c.body);
 assert.ok(submits.length>=2);
 assert.ok(submits.every(body=>JSON.stringify(body)===JSON.stringify({signature:'3'.repeat(88)})),'always the same signature');
 // Failed on-chain: nothing was charged.
 server.status='failed';server.registration='prepared';
 assert.deepEqual(await controller.incentiveStatus(),{...pending,registration:'failed'});
});

for(const status of [409,502])test(`a Phantom broadcast answered ${status} is followed as pending until Byte records it`,async()=>{
 const server:Server={market:byteMarket(),broadcast:{status},status:'prepared',registration:'prepared',reconcile:'prepared'};
 const {controller,calls,login}=setup(server,{signer:true});
 await login();
 // Signed and maybe sent: not an error to show, the bounty is followed.
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{registration:'pending'});
 assert.ok(calls.some(c=>c.path===`${BYTE_INCENTIVES_PATH}/bounty-1/broadcast`));
 const pending={marketId:'b1:p1',outcomeId:'yes',amount:'2000000'};
 assert.deepEqual(await controller.incentiveStatus(),{...pending,registration:'prepared'});
 server.status='confirmed';server.reconcile='confirmed';server.registration='registered';
 assert.deepEqual(await controller.incentiveStatus(),{...pending,registration:'registered'});
 assert.ok(calls.some(c=>c.path===`${BYTE_INCENTIVES_PATH}/bounty-1/submit`),'the signature it broadcast is submitted');
});

test('a signed bounty the server could not verify and rejected reports rejected, so the client stops following it',async()=>{
 const server:Server={market:byteMarket(),submit:{status:409},status:'prepared',registration:'prepared',reconcile:'prepared'};
 const {controller,login}=setup(server);
 await login();
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{registration:'pending'});
 // The intent never verifies (it stays prepared); the server ended its registration and alerted the operator.
 server.registration='rejected';
 assert.deepEqual(await controller.incentiveStatus(),{marketId:'b1:p1',outcomeId:'yes',amount:'2000000',registration:'rejected'});
});

for(const [ended,fields] of [['rejected',{registration:'rejected'}],['failed',{status:'failed'}]] as const)test(`a bounty reported ${ended} no longer blocks the next one`,async()=>{
 const server:Server={market:byteMarket(),submit:{status:409},status:'prepared',registration:'prepared',reconcile:'prepared'};
 const {controller,signed,login}=setup(server);
 await login();
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'}),{registration:'pending'});
 // The server never verifies it, so its reconcile stays pending; its registration or status is final.
 Object.assign(server,fields);
 assert.equal((await controller.incentiveStatus())?.registration,ended);
 // The old one still never verifies (its submit stays 409), but the device prepares and signs a new one.
 Object.assign(server,{status:'prepared',registration:'prepared'});
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'1000000'}),{registration:'pending'});
 assert.equal(signed.length,2);
});

test('the quote comes from the market route; 503 says Byte is unavailable',async()=>{
 const ok=setup({market:byteMarket()});
 await ok.login();
 const quote=await ok.controller.incentiveQuote('b1:p1','yes');
 assert.equal(quote.open,true);assert.equal(quote.minUnits,'1000000');assert.equal(quote.maxUnits,'50000000');
 assert.ok(ok.calls.some(c=>c.method==='GET'&&c.path==='/api/plot/v1/markets/b1/p1/incentive-quote?option=yes'));
 const down=setup({market:byteMarket(),quote:{status:503}});
 await down.login();
 await assert.rejects(down.controller.incentiveQuote('b1:p1','yes'),{message:'Byte is unavailable. Nothing was charged.'});
 const broken=setup({market:byteMarket(),quote:{open:'yes'}});
 await broken.login();
 await assert.rejects(broken.controller.incentiveQuote('b1:p1','yes'));
});

test('a bounty still confirming is reconciled first; while it stays pending nothing new is prepared',async()=>{
 const server:Server={market:byteMarket(),reconcile:'submitted'};
 const {controller,calls,values,signed,login}=setup(server);
 await login();
 await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'2000000'});
 // The last bounty is back to "submitted", as after a lost response.
 const key=[...values.keys()].find(k=>k.endsWith('.incentive'))!;
 values.set(key,JSON.stringify({...JSON.parse(values.get(key)!),stage:'submitted'}));
 await assert.rejects(controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'1000000'}),{message:'Your last bounty is still confirming. Try again in a moment.'});
 assert.equal(calls.filter(c=>c.path===BYTE_INCENTIVES_PATH).length,1);
 assert.ok(calls.some(c=>c.path===`${BYTE_INCENTIVES_PATH}/bounty-1/reconcile`));
 assert.equal(signed.length,1);
 // Once it confirms, the next bounty goes through.
 server.reconcile='confirmed';
 assert.deepEqual(await controller.addIncentive({marketId:'b1:p1',outcomeId:'yes',amount:'1000000'}),{registration:'registered'});
 assert.equal(signed.length,2);
});

test('Add is available only on an open market that takes bounties, with a session that can sign',async()=>{
 const cases:[string,Record<string,unknown>,boolean?][]=[
  ['canAdd false',{incentives:{canAdd:false,backedOutcomeId:'yes',options:[]}}],
  ['no incentives',{incentives:null}],
  ['locked',{chainStatus:'locked',twitchStatus:'locked'}],
  ['past its close',{closesAt:new Date(Date.now()-1000).toISOString()}],
  ['read-only session',{},true],
 ];
 for(const [name,fields,readOnly] of cases){
  const {controller,login}=setup({market:byteMarket(fields)},{readOnly});
  await login();
  assert.equal(controller.incentiveAvailable('b1:p1'),false,name);
 }
});

test('a bounty on the option that is not backable is refused before preparing',async()=>{
 const {controller,calls,login}=setup({market:byteMarket()});
 await login();
 await assert.rejects(controller.addIncentive({marketId:'b1:p1',outcomeId:'no',amount:'2000000'}),{message:'This option does not take bounties.'});
 assert.ok(!calls.some(c=>c.path===BYTE_INCENTIVES_PATH));
});
