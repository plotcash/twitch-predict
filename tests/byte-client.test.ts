import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {BYTE_PROVIDER_ID,BYTE_USDC_MINT,buildPlaceBetToken} from '../src/markets/byte/program.js';
import {parsePlotMarkets} from '../src/plot/plot-read-client.js';
import {PlotClientController} from '../src/plot/client-controller.js';
import type {ManagedInstruction,ManagedWalletClient} from '../src/plot/managed-wallet.js';

const wallet=Keypair.generate().publicKey.toBase58();
const marketAccount=Keypair.generate().publicKey.toBase58();
const token='ab'.repeat(32);
const future=new Date(Date.now()+3_600_000).toISOString();
const usdc={id:BYTE_USDC_MINT,symbol:'USDC',decimals:6};
const venue={by:'Byte',account:marketAccount,minBet:'100000',maxBet:'5000000',maxPool:'10000000'};
const plotMarket={id:'b0:p0',broadcasterId:'b0',predictionId:'p0',marketIdentity:'ef'.repeat(32),title:'PLOT market',options:[{id:'a',label:'A',optionIndex:0,stake:'600'},{id:'b',label:'B',optionIndex:1,stake:'400'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:100,treasuryBps:100,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future};
const byteMarket={...plotMarket,id:'b1:p1',broadcasterId:'b1',predictionId:'p1',marketIdentity:'cd'.repeat(32),title:'Byte market',options:[{id:'yes',label:'Yes',optionIndex:0,stake:'2000000'},{id:'no',label:'No',optionIndex:1,stake:'1000000'}],streamerBps:0,treasuryBps:0,providerId:BYTE_PROVIDER_ID,asset:usdc,venue};
const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
const plotAccount={wallet,balance:'1000',readStatus:'finalized',positions:[]};
const byteAccount={wallet,balance:'20000000',readStatus:'finalized',positions:[{marketId:byteMarket.id,optionId:'yes',optionIndex:0,sequence:'2',stake:'300000',payout:null,claimed:false,chainStatus:'open'}]};
const BYTE_INTENTS='/api/plot/v1/providers/byte-usdc-devnet/managed-intents';

const managed=(instruction:ManagedInstruction)=>({programId:instruction.programId,accounts:instruction.accounts,data:instruction.data});
function placeBet(overrides:Partial<{market:string;option:number;amount:bigint;nonce:bigint}>={}):ManagedInstruction{
 const ix=buildPlaceBetToken({market:marketAccount,bettor:wallet,option:0,amount:500_000n,nonce:2n,minWeight:0n,...overrides});
 return managed({programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')});
}

function setup(options:{markets:unknown[];instruction?:ManagedInstruction;byteAccount?:unknown}){
 const calls:{method:string;path:string;body:unknown}[]=[];
 const values=new Map<string,string>();
 const fetchImpl=(async(url:string|URL|Request,init?:RequestInit)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search,method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body):undefined;
  calls.push({method,path,body});
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets')return json({markets:options.markets});
  if(path==='/api/plot/v1/account')return json(plotAccount);
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`)return json(options.byteAccount??byteAccount);
  if(path===BYTE_INTENTS&&method==='POST')return json({id:'intent-1',status:'prepared',expiresAt:future,instruction:options.instruction??placeBet()});
  if(path===`${BYTE_INTENTS}/intent-1/submit`)return json({status:'confirmed'});
  return json({error:'not found'},404);
 }) as typeof fetch;
 const signed:ManagedInstruction[][]=[];
 const client:ManagedWalletClient={providerName:'Test wallet',async executeInstructions(instructions,{onPrepared}){signed.push(instructions);await onPrepared?.('provider-ref');return {hash:'signature-1'};},async pay(){throw new Error('unused');}};
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 return {calls,signed,client,controller};
}
const posts=(calls:{method:string;path:string}[])=>calls.filter(c=>c.method==='POST').map(c=>c.path);

test('parsePlotMarkets keeps providerId, asset and venue, and drops an invalid venue',()=>{
 const [plot,byte,broken,badAsset]=parsePlotMarkets({markets:[plotMarket,byteMarket,{...byteMarket,venue:{...venue,minBet:'0.1'}},{...byteMarket,asset:{id:'x',symbol:'X',decimals:40}}]});
 assert.equal(plot.providerId,undefined);
 assert.equal(plot.venue,undefined);
 assert.equal(byte.providerId,BYTE_PROVIDER_ID);
 assert.deepEqual(byte.asset,usdc);
 assert.deepEqual(byte.venue,venue);
 assert.equal(broken.venue,null);
 assert.equal(badAsset.asset,null);
 assert.throws(()=>parsePlotMarkets({markets:[{...byteMarket,providerId:'x'.repeat(65)}]}));
});

test('a managed session bets on a Byte market through the Byte lane',async()=>{
 const {calls,signed,client,controller}=setup({markets:[plotMarket,byteMarket]});
 await controller.loginWithSession({wallet,token,client});
 const snapshot=await controller.refresh();
 assert.ok(calls.some(c=>c.path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`));
 assert.deepEqual(snapshot.accounts[BYTE_PROVIDER_ID],byteAccount);
 assert.deepEqual(snapshot.account,plotAccount);
 assert.equal(controller.predictionAvailable(byteMarket.id),true);
 await controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'});
 const prepare=calls.find(c=>c.method==='POST'&&c.path===BYTE_INTENTS);
 assert.ok(prepare);
 assert.deepEqual(prepare.body,{wallet,operation:'place_prediction',parameters:{marketIdentity:byteMarket.marketIdentity,option:0,amount:'500000',sequence:'2'}});
 assert.equal(controller.snapshot().intent?.stage,'prepared');
 const done=await controller.signAndSubmitIntent();
 assert.deepEqual(signed,[[placeBet()]]);
 assert.ok(posts(calls).includes(`${BYTE_INTENTS}/intent-1/submit`));
 assert.equal(done.intent?.stage,'confirmed');
 assert.ok(!posts(calls).includes('/api/plot/v1/managed-intents'));
});

for(const [name,instruction] of [['another mint',(()=>{const ix=placeBet();ix.accounts[1]={...ix.accounts[1],pubkey:Keypair.generate().publicKey.toBase58()};return ix;})()],['another market',placeBet({market:Keypair.generate().publicKey.toBase58()})],['another amount',placeBet({amount:600_000n})]] as const){
 test(`an altered Byte instruction (${name}) never reaches the wallet`,async()=>{
  const {signed,client,controller}=setup({markets:[byteMarket],instruction});
  await controller.loginWithSession({wallet,token,client});
  await controller.refresh();
  await assert.rejects(()=>controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'}),/Invalid Byte instruction/);
  await assert.rejects(()=>controller.signAndSubmitIntent());
  assert.deepEqual(signed,[]);
  assert.notEqual(controller.snapshot().intent?.stage,'submitting');
 });
}

test('PLOT markets keep the default managed intents path and still read the Byte account while it has positions',async()=>{
 const {calls,client,controller}=setup({markets:[plotMarket]});
 await controller.loginWithSession({wallet,token,client});
 await controller.refresh();
 const snapshot=await controller.refresh();
 assert.equal(calls.filter(c=>c.path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`).length,2);
 assert.deepEqual(snapshot.accounts[BYTE_PROVIDER_ID],byteAccount);
 await assert.rejects(()=>controller.preparePrediction({marketId:plotMarket.id,optionId:'a',amount:'10'}));
 assert.deepEqual(posts(calls),['/api/plot/v1/managed-intents']);
});

test('a market from an unknown provider is not bettable',async()=>{
 const other={...byteMarket,id:'b2:p2',providerId:'other-venue'};
 const {calls,client,controller}=setup({markets:[other]});
 await controller.loginWithSession({wallet,token,client});
 await controller.refresh();
 assert.equal(controller.predictionAvailable(other.id),false);
 await assert.rejects(()=>controller.preparePrediction({marketId:other.id,optionId:'yes',amount:'500000'}),/Market not confirmed yet/);
 assert.deepEqual(posts(calls),[]);
});

test('a Phantom session without a signer reads the Byte lane but cannot bet',async()=>{
 const {calls,controller}=setup({markets:[byteMarket]});
 await controller.loginWithSession({wallet,token});
 const snapshot=await controller.refresh();
 assert.equal(snapshot.readOnly,true);
 assert.deepEqual(snapshot.accounts[BYTE_PROVIDER_ID],byteAccount);
 assert.equal(controller.predictionAvailable(byteMarket.id),false);
 await assert.rejects(()=>controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'}),/Market not confirmed yet/);
 assert.deepEqual(posts(calls),[]);
});

test('a Byte account read that missed a market blocks Byte bets instead of starting over at nonce 0',async()=>{
 // The server could not read the market that holds the bet: no position, and the read is not final.
 const incomplete={...byteAccount,readStatus:'confirming',positions:[]};
 const {calls,client,controller}=setup({markets:[byteMarket],byteAccount:incomplete});
 await controller.loginWithSession({wallet,token,client});
 const snapshot=await controller.refresh();
 assert.deepEqual(snapshot.accounts[BYTE_PROVIDER_ID],incomplete);
 assert.equal(controller.predictionAvailable(byteMarket.id),false);
 await assert.rejects(()=>controller.preparePrediction({marketId:byteMarket.id,optionId:'yes',amount:'500000'}),/Market not confirmed yet/);
 assert.deepEqual(posts(calls),[]);
});

test('preparePrediction applies the venue min, max and pool',async()=>{
 const tight={...byteMarket,venue:{...venue,maxPool:'7000000'}};
 const {calls,client,controller}=setup({markets:[tight,{...byteMarket,id:'b3:p3',marketIdentity:'12'.repeat(32),venue:undefined}]});
 await controller.loginWithSession({wallet,token,client});
 await controller.refresh();
 const bet=(amount:string,marketId=tight.id)=>controller.preparePrediction({marketId,optionId:'yes',amount});
 await assert.rejects(()=>bet('99999'),{message:'Minimum bet is 0.1 USDC.'});
 await assert.rejects(()=>bet('5000001'),{message:'Maximum bet is 5 USDC.'});
 await assert.rejects(()=>bet('4500000'),{message:'This market can take up to 4 USDC more.'});
 await assert.rejects(()=>bet('500000','b3:p3'),/Market not confirmed yet/);
 assert.equal(controller.predictionAvailable('b3:p3'),false);
 assert.deepEqual(posts(calls),[]);
});
