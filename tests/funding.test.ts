import {FundingChainFixture as Chain} from './fixtures/funding-chain.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {ComputeBudgetProgram,SystemProgram,Keypair,Transaction} from '@solana/web3.js';
import {Points} from '../src/points.js';
import {Funding} from '../src/funding.js';
import {fundingAmount,fundingPackageAmount,POINT_PACKAGES,USDC_DEVNET,USDC_MAINNET,MAINNET_GENESIS,type PublicFundingOrder} from '../src/funding-model.js';
import {DEVNET_GENESIS} from '../src/byte-model.js';
import {demoPrediction} from '../src/mirror.js';
import {usdcAccount,usdcTransfer,TOKEN_PROGRAM,ASSOCIATED_PROGRAM} from '../src/funding-transfer.js';

async function setup(){
  const dir=await mkdtemp(`${tmpdir()}/points-funding-`),points=new Points(dir);await points.load();
  const wallet=Keypair.generate(),treasury=Keypair.generate(),account=await points.walletLogin(wallet.publicKey.toBase58()),chain=new Chain();
  const options={chain,treasury,enabled:true,price:async()=>'150.125'};
  return {dir,points,wallet,treasury,token:account.token,chain,funding:new Funding(points,{},options),options};
}
function sign(order:PublicFundingOrder,wallet:Keypair){const tx=Transaction.from(Buffer.from(order.transaction,'base64'));tx.sign(wallet);return tx.serialize().toString('base64');}

test('conversion preserves base units and floors points and withdrawals without floating point',()=>{
  assert.deepEqual(fundingAmount('deposit','USDC','1.234567','1'),{points:1234,units:'1234567'});
  assert.deepEqual(fundingAmount('deposit','SOL','0.1','150.125'),{points:15012,units:'100000000'});
  assert.deepEqual(fundingAmount('withdraw','USDC','1000','1'),{points:1000,units:'1000000'});
  assert.deepEqual(fundingAmount('withdraw','SOL','1000','150'),{points:1000,units:'6666666'});
  for(const amount of ['-1','NaN','1e3','0','1.0000001','1000000000'])assert.throws(()=>fundingAmount('deposit','USDC',amount,'1'));
  assert.throws(()=>fundingAmount('withdraw','USDC','1.5','1'));
});
test('USDC purchase verifies signatures and finalized bytes, credits once across restart and uses the betting balance',async()=>{
  const s=await setup();try{
    const order=await s.funding.quote(s.token,'deposit','USDC','2');
    const tx=Transaction.from(Buffer.from(order.transaction,'base64'));
    assert(tx.instructions.find(ix=>ix.programId.equals(TOKEN_PROGRAM))!.keys.some(k=>k.pubkey.toBase58()===USDC_DEVNET));
    const result=await s.funding.submit(s.token,order.id,sign(order,s.wallet));assert.equal(result.status,'pending');assert.equal(s.points.me(s.token).balance,10000);
    s.chain.finalize(result.signature!);await s.funding.submit(s.token,order.id);await s.funding.submit(s.token,order.id);
    assert.equal(s.points.me(s.token).balance,12000);assert.equal(s.points.me(s.token).ledger.filter(l=>l.kind==='deposit').length,1);
    const reloaded=new Points(s.dir);await reloaded.load();const funding=new Funding(reloaded,{},s.options);await funding.submit(s.token,order.id);assert.equal(reloaded.me(s.token).balance,12000);
    const market=await reloaded.accept(demoPrediction(),true);await reloaded.bet(s.token,market.key,market.outcomes[0].id,11000,crypto.randomUUID());assert.equal(reloaded.me(s.token).balance,1000);
    assert(!('signedTransaction' in funding.list(s.token)[0]));assert(!('accountId' in funding.list(s.token)[0]));
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
test('withdrawal reserves the same balance, rejects overspending and refunds a finalized failure once',async()=>{
  const s=await setup();try{
    const first=await s.funding.quote(s.token,'withdraw','SOL','7000'),second=await s.funding.quote(s.token,'withdraw','USDC','7000');
    const result=await s.funding.submit(s.token,first.id);assert.equal(result.status,'pending');assert.equal(s.points.me(s.token).balance,3000);
    await assert.rejects(s.funding.submit(s.token,second.id),/Saldo insuficiente/);assert.equal(s.chain.broadcasts,1);
    s.chain.finalize(result.signature!,true);await s.funding.submit(s.token,first.id);await s.funding.submit(s.token,first.id);assert.equal(s.points.me(s.token).balance,10000);
    assert.equal(s.points.me(s.token).ledger.filter(l=>l.kind==='withdraw-refund').length,1);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
test('uncertain broadcast remains reserved, reuses the signature after restart, and expires only after finalized height',async()=>{
  const s=await setup();try{
    s.chain.failSend=true;const order=await s.funding.quote(s.token,'withdraw','USDC','1000');const pending=await s.funding.submit(s.token,order.id);
    assert.equal(pending.status,'pending');assert.equal(s.points.me(s.token).balance,9000);
    const reloaded=new Points(s.dir);await reloaded.load();const funding=new Funding(reloaded,{},s.options);
    const retry=await funding.submit(s.token,order.id);assert.equal(retry.signature,pending.signature);assert.equal(reloaded.me(s.token).balance,9000);
    s.chain.height=101;assert.equal((await funding.submit(s.token,order.id)).status,'expired');assert.equal(reloaded.me(s.token).balance,10000);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
test('modified or unsigned purchases and foreign accounts cannot send or credit funds',async()=>{
  const s=await setup();try{
    const order=await s.funding.quote(s.token,'deposit','SOL','0.1');
    const altered=Transaction.from(Buffer.from(order.transaction,'base64'));altered.instructions.find(ix=>ix.programId.equals(SystemProgram.programId))!.data[4]^=1;altered.sign(s.wallet);
    await assert.rejects(s.funding.submit(s.token,order.id,altered.serialize().toString('base64')),/no coincide/);
    await assert.rejects(s.funding.submit(s.token,order.id,order.transaction),/firma.*no es válida/);
    const other=await s.points.walletLogin(Keypair.generate().publicKey.toBase58());assert.throws(()=>s.funding.submit(other.token,order.id),/Unknown operation/);
    assert.equal(s.chain.broadcasts,0);assert.equal(s.points.me(s.token).balance,10000);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
test('simultaneous submits have one reservation and one broadcast; concurrent orders cannot overspend',async()=>{
  const s=await setup();try{
    const order=await s.funding.quote(s.token,'withdraw','USDC','6000');
    await Promise.all([s.funding.submit(s.token,order.id),s.funding.submit(s.token,order.id)]);assert.equal(s.chain.broadcasts,1);assert.equal(s.points.me(s.token).balance,4000);
    s.chain.finalize(s.funding.list(s.token)[0].signature!);await s.funding.submit(s.token,order.id);assert.equal(s.points.me(s.token).balance,4000);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
test('disabled treasury and RPC network mismatches fail closed',async()=>{
  const s=await setup();try{
    assert.equal(new Funding(s.points,{}).config().enabled,false);
    await assert.rejects(new Funding(s.points,{}).quote(s.token,'deposit','USDC','1'),/habilitados/);
    s.chain.genesis='mainnet';await assert.rejects(s.funding.quote(s.token,'deposit','USDC','1'),/devnet/);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
test('USDC instruction encodes the token ABI, destination account, signer and six decimals',()=>{
  const sender=Keypair.fromSeed(new Uint8Array(32).fill(1)).publicKey,recipient=Keypair.fromSeed(new Uint8Array(32).fill(2)).publicKey;
  const [create,transfer]=usdcTransfer(sender,recipient,1234567n);
  assert(create.programId.equals(ASSOCIATED_PROGRAM));assert.equal(create.data.toString('hex'),'01');assert(create.keys[1].pubkey.equals(usdcAccount(recipient)));
  assert(transfer.programId.equals(TOKEN_PROGRAM));assert.equal(transfer.data.toString('hex'),'0c87d612000000000006');assert(transfer.keys[0].pubkey.equals(usdcAccount(sender)));assert(transfer.keys[2].pubkey.equals(usdcAccount(recipient)));assert(transfer.keys[3].isSigner);
});
test('a failed disk commit never sends a withdrawal or reserves points',async()=>{
  const s=await setup();try{
    const order=await s.funding.quote(s.token,'withdraw','USDC','1000');await mkdir(`${s.dir}/points.json.tmp`);
    await assert.rejects(s.funding.submit(s.token,order.id));assert.equal(s.chain.broadcasts,0);assert.equal(s.points.me(s.token).balance,10000);
    await rm(`${s.dir}/points.json.tmp`,{recursive:true});await s.funding.submit(s.token,order.id);assert.equal(s.points.me(s.token).balance,9000);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
test('the default SOL price source checks its currency and response freshness',async t=>{
  const s=await setup();try{
    const price=t.mock.method(globalThis,'fetch',async(input:unknown)=>{
      assert.equal(String(input),'https://api.coinbase.com/v2/prices/SOL-USDC/spot');
      return Response.json({data:{amount:'150',base:'SOL',currency:'USDC'}},{headers:{date:new Date().toUTCString()}});
    });
    const funding=new Funding(s.points,{}, {chain:s.chain,treasury:s.treasury,enabled:true});
    assert.equal((await funding.quote(s.token,'deposit','SOL','0.01')).points,1500);
    price.mock.mockImplementation(async()=>Response.json({data:{amount:'150',base:'SOL',currency:'USDC'}},{headers:{date:new Date(Date.now()-120000).toUTCString()}}));
    await assert.rejects(funding.quote(s.token,'deposit','SOL','0.01'),/actualizada/);
  }finally{t.mock.restoreAll();await rm(s.dir,{recursive:true,force:true});}
});
test('mainnet selects Circle mainnet USDC, verifies genesis, and cannot withdraw a devnet-funded balance',async()=>{
  const s=await setup();try{
    s.chain.genesis=MAINNET_GENESIS;
    const mainnet=new Funding(s.points,{POINTS_NETWORK:'mainnet-beta'},s.options);
    assert.equal(mainnet.config().network,'mainnet-beta');
    const quote=await mainnet.quote(s.token,'deposit','USDC','1');
    const tx=Transaction.from(Buffer.from(quote.transaction,'base64'));assert(tx.instructions.find(ix=>ix.programId.equals(TOKEN_PROGRAM))!.keys.some(k=>k.pubkey.toBase58()===USDC_MAINNET));
    s.chain.genesis=DEVNET_GENESIS;
    await assert.rejects(s.funding.quote(s.token,'withdraw','USDC','1000'),/another network/);
    assert.throws(()=>s.funding.submit(s.token,quote.id),/another network/);
    assert.equal(s.chain.broadcasts,0);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});

test('packages keep advertised points and round SOL payment up to the nearest lamport',async()=>{
  for(const pack of POINT_PACKAGES){
    assert.deepEqual(fundingPackageAmount('USDC',pack.id,'1'),{points:pack.points,units:String(pack.points*1000)});
    const sol=fundingPackageAmount('SOL',pack.id,'150.125');
    const numerator=BigInt(pack.points)*1_000_000_000n*1_000_000n,denominator=150125000n*1000n;
    assert(BigInt(sol.units)*denominator>=numerator);
    assert((BigInt(sol.units)-1n)*denominator<numerator);
  }
  assert.throws(()=>fundingPackageAmount('SOL','unknown','150'));
  const s=await setup();try{
    const order=await s.funding.quote(s.token,'deposit','SOL',{packageId:'points-1000'});
    assert.equal(order.points,1000);
    const submitted=await s.funding.submit(s.token,order.id,sign(order,s.wallet));
    s.chain.finalize(submitted.signature!);await s.funding.submit(s.token,order.id);
    assert.equal(s.points.me(s.token).balance,11000);
    await assert.rejects(s.funding.quote(s.token,'withdraw','USDC',{packageId:'points-1000'}),/comprar/);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});

test('pricing works with payments disabled and never creates or broadcasts an order',async()=>{
  const s=await setup();try{
    const funding=new Funding(s.points,{}, {...s.options,treasury:undefined,enabled:false});
    const usdc=await funding.estimate('deposit','USDC',{packageId:'points-5000'});
    assert.equal(usdc.points,5000);assert.equal(usdc.units,'5000000');assert(!('id' in usdc));assert(!('transaction' in usdc));
    const sol=await funding.estimate('deposit','SOL',{packageId:'points-1000'});
    assert.deepEqual({points:sol.points,units:sol.units},fundingPackageAmount('SOL','points-1000','150.125'));
    assert.equal(s.points.fundingOrders(s.token).length,0);assert.equal(s.chain.broadcasts,0);
    await assert.rejects(funding.quote(s.token,'deposit','USDC',{packageId:'points-5000'}),/habilitados/);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});

test('a public treasury address receives purchases without a server signing key',async()=>{
  const s=await setup();try{
    const funding=new Funding(s.points,{POINTS_PAYMENTS_ENABLED:'true',POINTS_NETWORK:'devnet',POINTS_TREASURY_ADDRESS:s.treasury.publicKey.toBase58()},{chain:s.chain,price:async()=>'150'});
    assert.equal(funding.config().enabled,true);assert.equal(funding.config().withdrawalsEnabled,false);
    const order=await funding.quote(s.token,'deposit','SOL',{packageId:'points-1000'});
    const tx=Transaction.from(Buffer.from(order.transaction,'base64'));
    assert.equal(tx.instructions.find(ix=>ix.programId.equals(SystemProgram.programId))!.keys[1].pubkey.toBase58(),s.treasury.publicKey.toBase58());
    const submitted=await funding.submit(s.token,order.id,sign(order,s.wallet));s.chain.finalize(submitted.signature!);await funding.submit(s.token,order.id);assert.equal(s.points.me(s.token).balance,11000);
    await assert.rejects(funding.quote(s.token,'withdraw','SOL','1000'),/firmante/);
    assert.throws(()=>new Funding(s.points,{POINTS_TREASURY_ADDRESS:Keypair.generate().publicKey.toBase58()},s.options),/no coincide/);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});

test('Phantom fee behavior preserves an explicit quote and still rejects changed payment intent',async()=>{
  const s=await setup();try{
    const order=await s.funding.quote(s.token,'deposit','SOL',{packageId:'points-1000'});
    const tx=Transaction.from(Buffer.from(order.transaction,'base64'));
    const budget=tx.instructions.filter(ix=>ix.programId.equals(ComputeBudgetProgram.programId));
    assert.equal(budget.length,2);assert.equal(budget[0].data.readUInt32LE(1),200000);assert.equal(budget[1].data.readBigUInt64LE(1),1000n);
    const original=tx.serializeMessage();
    if(!budget.length)tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000}));
    tx.sign(s.wallet);assert(tx.serializeMessage().equals(original));
    const pending=await s.funding.submit(s.token,order.id,tx.serialize().toString('base64'));
    s.chain.finalize(pending.signature!);await s.funding.submit(s.token,order.id);assert.equal(s.points.me(s.token).balance,11000);
    for(const change of ['recipient','amount','priority fee','extra instruction','blockhash'] as const){
      const next=await s.funding.quote(s.token,'deposit','SOL',{packageId:'points-1000'});
      const altered=Transaction.from(Buffer.from(next.transaction,'base64')),transfer=altered.instructions.find(ix=>ix.programId.equals(SystemProgram.programId))!;
      if(change==='recipient')transfer.keys[1].pubkey=Keypair.generate().publicKey;
      if(change==='amount')transfer.data[4]^=1;
      if(change==='priority fee')altered.instructions[1]=ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000000});
      if(change==='extra instruction')altered.add(SystemProgram.transfer({fromPubkey:s.wallet.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1}));
      if(change==='blockhash')altered.recentBlockhash=Keypair.generate().publicKey.toBase58();
      altered.sign(s.wallet);await assert.rejects(s.funding.submit(s.token,next.id,altered.serialize().toString('base64')));
    }
    assert.equal(s.chain.broadcasts,1);assert.equal(s.points.me(s.token).balance,11000);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});

test('a valid wallet account-table reorder is verified, finalized and credited exactly once',async()=>{
  const {Message}=await import('@solana/web3.js');
  const s=await setup();try{
    const order=await s.funding.quote(s.token,'deposit','SOL',{packageId:'points-1000'});
    const expected=Transaction.from(Buffer.from(order.transaction,'base64')),message=expected.compileMessage();
    assert(message.header.numReadonlyUnsignedAccounts>=2);
    const indices=message.accountKeys.map((_key,i)=>i),last=indices.length-1;[indices[last],indices[last-1]]=[indices[last-1],indices[last]];
    const reordered=new Message({header:message.header,accountKeys:indices.map(i=>message.accountKeys[i].toBase58()),recentBlockhash:message.recentBlockhash,instructions:message.instructions.map(ix=>({...ix,programIdIndex:indices.indexOf(ix.programIdIndex),accounts:ix.accounts.map(i=>indices.indexOf(i))}))});
    const signed=Transaction.populate(reordered,['1'.repeat(64)]);signed.sign(s.wallet);
    assert(!signed.serializeMessage().equals(expected.serializeMessage()));assert(signed.verifySignatures());
    const pending=await s.funding.submit(s.token,order.id,signed.serialize().toString('base64'));
    s.chain.finalize(pending.signature!);await s.funding.submit(s.token,order.id);await s.funding.submit(s.token,order.id);
    assert.equal(s.points.me(s.token).balance,11000);assert.equal(s.chain.broadcasts,1);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});

test('missing or insufficient Circle USDC fails before generating a payment request',async()=>{
  const s=await setup();try{
    s.chain.missingUsdc=true;await assert.rejects(s.funding.quote(s.token,'deposit','USDC',{packageId:'points-1000'}),/No tenés USDC de Circle en devnet/);
    s.chain.missingUsdc=false;s.chain.tokenBalance=999999n;await assert.rejects(s.funding.quote(s.token,'deposit','USDC',{packageId:'points-1000'}),/Saldo insuficiente de USDC de Circle/);
    assert.equal(s.points.fundingOrders(s.token).length,0);assert.equal(s.chain.broadcasts,0);
  }finally{await rm(s.dir,{recursive:true,force:true});}
});
