import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {
  ATA_PROGRAM,BYTE_PROGRAM,BYTE_TOKEN_PROGRAM,BYTE_USDC_MINT,CLAIM_TOKEN,PLACE_BET_TOKEN,
  associatedTokenAddress,betAddress,buildClaimToken,buildPlaceBetToken,createAtaIdempotent,decodeByteMarketAccount,decodePlaceBetToken,validateBytePlaceBet,
  type PlaceBet,
} from '../src/markets/byte/program.js';
import {compiledExecution} from '../src/cloud/plot/swig-execution.js';
import type {ManagedInstruction} from '../src/plot/managed-wallet.js';
import type {PlotRequest} from '../src/plot/plot-intent-client.js';
import {byteFixture,swigExecution} from './fixtures/byte-transport.js';

const program=new PublicKey(BYTE_PROGRAM),mint=new PublicKey(BYTE_USDC_MINT),token=new PublicKey(BYTE_TOKEN_PROGRAM),ataProgram=new PublicKey(ATA_PROGRAM);
const nonceLe=(nonce:bigint)=>{const out=Buffer.alloc(8);out.writeBigUInt64LE(nonce);return out;};
const ataByHand=(owner:PublicKey)=>PublicKey.findProgramAddressSync([owner.toBuffer(),token.toBuffer(),mint.toBuffer()],ataProgram)[0].toBase58();
const betByHand=(market:PublicKey,bettor:PublicKey,nonce:bigint)=>PublicKey.findProgramAddressSync([Buffer.from('bet'),market.toBuffer(),bettor.toBuffer(),nonceLe(nonce)],program)[0].toBase58();
const managed=(ix:TransactionInstruction):ManagedInstruction=>({programId:ix.programId.toBase58(),accounts:ix.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable})),data:Buffer.from(ix.data).toString('base64')});
const random=()=>Keypair.generate().publicKey.toBase58();

const market=Keypair.generate().publicKey,bettor=Keypair.generate().publicKey;
const bet:PlaceBet={market:market.toBase58(),bettor:bettor.toBase58(),option:1,amount:2_500_000n,nonce:3n,minWeight:7n};
const request:PlotRequest={wallet:bet.bettor,operation:'place_prediction',parameters:{marketIdentity:'a'.repeat(64),option:1,amount:'2500000',sequence:'3'}};

test('PlaceBetToken has the 33-byte layout and the nine accounts in order with their flags',()=>{
  const ix=buildPlaceBetToken(bet),data=Buffer.from(ix.data);
  assert.equal(ix.programId.toBase58(),BYTE_PROGRAM);
  assert.equal(data.length,33);
  assert.equal(data.subarray(0,8).toString('hex'),'9f8dd94084a55f84');
  assert.deepEqual(PLACE_BET_TOKEN,Buffer.from('9f8dd94084a55f84','hex'));
  assert.equal(data[8],1);
  assert.equal(data.readBigUInt64LE(9),2_500_000n);
  assert.equal(data.readBigUInt64LE(17),3n);
  assert.equal(data.readBigUInt64LE(25),7n);
  assert.equal(betAddress(bet.market,bet.bettor,3n),betByHand(market,bettor,3n));
  assert.deepEqual(ix.keys.map(key=>[key.pubkey.toBase58(),key.isSigner,key.isWritable]),[
    [bet.market,false,true],
    [BYTE_USDC_MINT,false,false],
    [ataByHand(market),false,true],
    [ataByHand(bettor),false,true],
    [betByHand(market,bettor,3n),false,true],
    [bet.bettor,true,true],
    [bet.bettor,true,true],
    [BYTE_TOKEN_PROGRAM,false,false],
    [SystemProgram.programId.toBase58(),false,false],
  ]);
  assert.deepEqual(decodePlaceBetToken(managed(ix)),bet);
});

test('the ATA of an owner off the curve (a Swig wallet PDA) is derived',()=>{
  const offCurve=new PublicKey(betAddress(bet.market,bet.bettor,0n));
  assert.equal(PublicKey.isOnCurve(offCurve.toBytes()),false);
  assert.equal(associatedTokenAddress(offCurve.toBase58()),ataByHand(offCurve));
  assert.equal(associatedTokenAddress(bet.bettor),ataByHand(bettor));
});

test('validateBytePlaceBet accepts the exact instruction and rejects every alteration',()=>{
  const good=managed(buildPlaceBetToken(bet));
  validateBytePlaceBet(good,request,bet.market);
  const mutate=(change:(ix:ManagedInstruction)=>void)=>{const ix=structuredClone(good);change(ix);return ix;};
  const rejects=(name:string,ix:ManagedInstruction,req:PlotRequest=request,account:string|undefined=bet.market)=>
    assert.throws(()=>validateBytePlaceBet(ix,req,account),{message:'Invalid Byte instruction.'},name);
  rejects('other program',mutate(ix=>{ix.programId=random();}));
  rejects('other mint',mutate(ix=>{ix.accounts[1].pubkey=random();}));
  rejects('other token program',mutate(ix=>{ix.accounts[7].pubkey='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';}));
  rejects('permuted accounts',mutate(ix=>{[ix.accounts[2],ix.accounts[3]]=[ix.accounts[3],ix.accounts[2]];}));
  rejects('foreign bettor ATA',mutate(ix=>{ix.accounts[3].pubkey=associatedTokenAddress(random());}));
  rejects('bet PDA with another nonce',mutate(ix=>{ix.accounts[4].pubkey=betAddress(bet.market,bet.bettor,4n);}));
  rejects('market differs from the published account',good,request,random());
  assert.throws(()=>validateBytePlaceBet(good,request,undefined),{message:'Invalid Byte instruction.'},'no published market account');
  rejects('other option',good,{...request,parameters:{...request.parameters,option:0}});
  rejects('other amount',good,{...request,parameters:{...request.parameters,amount:'2500001'}});
  rejects('other nonce',good,{...request,parameters:{...request.parameters,sequence:'2'}});
  rejects('other wallet',good,{...request,wallet:random()});
  rejects('extra signer flag',mutate(ix=>{ix.accounts[1].isSigner=true;}));
  rejects('extra signer account',mutate(ix=>{ix.accounts.push({pubkey:random(),isSigner:true,isWritable:false});}));
  rejects('altered discriminator',mutate(ix=>{const data=Buffer.from(ix.data,'base64');data[0]^=1;ix.data=data.toString('base64');}));
});

test('ClaimToken follows the research account order and its data is only the discriminator',()=>{
  const rentPayer=random(),ix=buildClaimToken({market:bet.market,bettor:bet.bettor,nonce:3n,rentPayer});
  assert.equal(ix.programId.toBase58(),BYTE_PROGRAM);
  assert.deepEqual(Buffer.from(ix.data),CLAIM_TOKEN);
  assert.equal(Buffer.from(ix.data).toString('hex'),'74ce1bbfa6130049');
  assert.deepEqual(ix.keys.map(key=>[key.pubkey.toBase58(),key.isSigner,key.isWritable]),[
    [bet.market,false,true],
    [BYTE_USDC_MINT,false,false],
    [ataByHand(market),false,true],
    [betByHand(market,bettor,3n),false,true],
    [bet.bettor,false,true],
    [ataByHand(bettor),false,true],
    [rentPayer,false,true],
    [BYTE_TOKEN_PROGRAM,false,false],
  ]);
  const payer=random(),create=createAtaIdempotent(payer,bet.bettor);
  assert.equal(create.programId.toBase58(),ATA_PROGRAM);
  assert.deepEqual([...create.data],[1]);
  assert.deepEqual(create.keys.map(key=>[key.pubkey.toBase58(),key.isSigner,key.isWritable]),[
    [payer,true,true],[ataByHand(bettor),false,true],[bet.bettor,false,false],[BYTE_USDC_MINT,false,false],
    [SystemProgram.programId.toBase58(),false,false],[BYTE_TOKEN_PROGRAM,false,false],
  ]);
});

async function openMarket(){
  const fixture=byteFixture();
  const response=await fixture.fetch('https://app.bytearena.fun/api/partner/markets',{method:'POST',headers:{authorization:'Bearer byte-test-only','content-type':'application/json','idempotency-key':'req-1'},body:JSON.stringify({title:'Who wins?',options:['Yes','No'],windowSecs:600,currency:'usdc'})});
  assert.equal(response.status,201);
  const {market:created}=await response.json() as {market:{id:string;chain:{market:string}}};
  const wallet=Keypair.generate();
  fixture.state.balances[associatedTokenAddress(wallet.publicKey.toBase58())]=50_000_000n;
  const {blockhash}=await fixture.connection.getLatestBlockhash();
  const signed=(ix:TransactionInstruction,signer=wallet)=>{const tx=new Transaction({feePayer:signer.publicKey,recentBlockhash:blockhash}).add(ix);tx.sign(signer);return tx.serialize();};
  const place=(amount:bigint,nonce=0n)=>buildPlaceBetToken({market:created.chain.market,bettor:wallet.publicKey.toBase58(),option:0,amount,nonce,minWeight:0n});
  return {fixture,created,wallet,signed,place};
}

test('the fixture accepts a valid signed bet and moves pools, balances and the bet account',async()=>{
  const {fixture,created,wallet,signed,place}=await openMarket();
  assert.deepEqual(fixture.state.calls,['POST /api/partner/markets']);
  assert.equal((await fixture.connection.getAccountInfo(new PublicKey(created.chain.market)))?.owner.toBase58(),BYTE_PROGRAM);
  const signature=await fixture.connection.sendRawTransaction(signed(place(2_000_000n)));
  const stored=fixture.state.markets[0];
  assert.deepEqual(stored.pools,[2_000_000n,0n]);
  assert.equal(stored.total,2_000_000n);
  const owner=wallet.publicKey.toBase58();
  assert.equal(fixture.state.balances[associatedTokenAddress(owner)],48_000_000n);
  assert.equal(fixture.state.balances[associatedTokenAddress(created.chain.market)],2_000_000n);
  assert.equal(fixture.state.accounts.get(betAddress(created.chain.market,owner,0n))?.owner,BYTE_PROGRAM);
  const tx=await fixture.connection.getTransaction(signature);
  assert.equal(tx?.meta?.err,null);
  const tokenDelta=(list:{owner?:string;uiTokenAmount:{amount:string}}[]|null|undefined)=>list?.find(entry=>entry.owner===owner)?.uiTokenAmount.amount;
  assert.equal(tokenDelta(tx?.meta?.preTokenBalances),'50000000');
  assert.equal(tokenDelta(tx?.meta?.postTokenBalances),'48000000');
});

test('the fixture rejects bad signatures, programs, PDAs, mints, amounts and a full pool',async()=>{
  const {fixture,created,wallet,signed,place}=await openMarket();
  const owner=wallet.publicKey.toBase58();
  const rejects=async(name:string,raw:Buffer|Uint8Array,reason:RegExp)=>{
    await assert.rejects(fixture.connection.sendRawTransaction(raw),(error:Error)=>/^fixture rejected: /.test(error.message)&&reason.test(error.message),name);
    assert.equal(fixture.state.markets[0].total,0n,name);
  };
  const raw=Buffer.from(signed(place(1_000_000n)));raw[1]^=1;
  await rejects('invalid signature',raw,/signature/);
  const good=place(1_000_000n);
  await rejects('other program',signed(new TransactionInstruction({programId:Keypair.generate().publicKey,keys:good.keys,data:good.data})),/program/);
  const keys=(index:number,pubkey:string)=>good.keys.map((key,i)=>i===index?{...key,pubkey:new PublicKey(pubkey)}:key);
  await rejects('bet PDA derived with another nonce',signed(new TransactionInstruction({programId:program,keys:keys(4,betAddress(created.chain.market,owner,1n)),data:good.data})),/bet PDA/);
  await rejects('other mint',signed(new TransactionInstruction({programId:program,keys:keys(1,random()),data:good.data})),/mint/);
  await rejects('below the minimum',signed(place(99_999n)),/minimum/);
  await rejects('above maxBet',signed(place(25_000_001n)),/max bet/);
  fixture.state.config={maxPool:2_500_000};
  await rejects('pool exceeded',signed(place(3_000_000n)),/pool/);
  await fixture.connection.sendRawTransaction(signed(place(2_500_000n)));
  assert.equal(fixture.state.markets[0].total,2_500_000n);
});

test('swigExecution wraps the instruction as a direct Swig CPI the verifier can read',()=>{
  const ix=buildPlaceBetToken(bet),execution=compiledExecution(swigExecution(ix,bet.bettor),bet.bettor,'not swig');
  assert.equal(execution.swig,true);
  assert.equal(execution.instructions.length,1);
  assert.equal(execution.instructions[0].programId,BYTE_PROGRAM);
  assert.deepEqual(execution.instructions[0].accounts,ix.keys.map(key=>key.pubkey.toBase58()));
  assert.deepEqual(execution.instructions[0].data,Buffer.from(ix.data));
});

// Devnet account CzBYpsSQ45R9cvLTSqvJ3CHpPUWYD84d7fZaEvTMcBoi (pm_50e897eead), read 2026-12-09 with one bet of 1 USDC on option 0, Byte voided it but
// its on-chain transaction failed: the account is still open.
const OBSERVED_MARKET='dbbed53700e3c69aff009b94ebfe9b07c16815fa493f78658cd61ac024775007e3c6fc79878064d250e900000000000000000000000000000000000000000000000000000000000000000d000000706d5f35306538393765656164000200c8a7186b00000000f3a8186b00000000000000000000000040420f0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000007a540e00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000040420f0000000000000000000000000000000000000000000000000000000000010000000000000040787d01000000000065cd1d000000003b442cb3912157f13a933d0134282d032b5ffecd01a2dbf1b7790608df002ea700000000000000000000000000000000000000';

const OBSERVED_PM='pm_50e897eead';

test('the market account gives its on-chain pools, total and whether Byte settled it',()=>{
  const data=Buffer.from(OBSERVED_MARKET,'hex');
  assert.deepEqual(decodeByteMarketAccount({owner:BYTE_PROGRAM,data},2,OBSERVED_PM),{settled:false,pools:[1_000_000n,0n],total:1_000_000n});
  const resolved=Buffer.from(data);resolved[91]=1;
  assert.equal(decodeByteMarketAccount({owner:program,data:resolved},2,OBSERVED_PM)?.settled,true);
  assert.equal(decodeByteMarketAccount(null,2,OBSERVED_PM),null,'swept after settlement');
});

test('a market account that does not fit the observed layout is not read',()=>{
  const data=Buffer.from(OBSERVED_MARKET,'hex');
  assert.equal(decodeByteMarketAccount({owner:SystemProgram.programId,data},2,OBSERVED_PM),null,'another owner');
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data:data.subarray(0,320)},2,OBSERVED_PM),null,'another size');
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data},3,OBSERVED_PM),null,'another option count');
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data},2,'pm_another'),null,'another pm than the binding');
  const discriminator=Buffer.from(data);discriminator[0]^=1;
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data:discriminator},2,OBSERVED_PM),null,'another discriminator');
  const prefix=Buffer.from(data);prefix.writeUInt32LE(12,74);
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data:prefix},2,OBSERVED_PM),null,'length prefix disagrees with the pm');
  const unbalanced=Buffer.from(data);unbalanced.writeBigUInt64LE(2_000_000n,214);
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data:unbalanced},2,OBSERVED_PM),null,'pools that do not add up to the total');
});

test('the market account fields move with the length of the pm id',()=>{
  const observed=Buffer.from(OBSERVED_MARKET,'hex'),pm='pm_66f4e2c7e6cbd726';
  const base=78+pm.length,data=Buffer.alloc(base+230);
  observed.subarray(0,8).copy(data,0);data.writeUInt32LE(pm.length,74);Buffer.from(pm,'utf8').copy(data,78);
  observed.subarray(91).copy(data,base);
  data[base+1]=2;data.writeBigUInt64LE(500_000n,base+27);data.writeBigUInt64LE(0n,base+27+8);
  data.writeBigUInt64LE(500_000n,base+123);data[base]=2;
  assert.deepEqual(decodeByteMarketAccount({owner:BYTE_PROGRAM,data},2,pm),{settled:true,pools:[500_000n,0n],total:500_000n});
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data},2,OBSERVED_PM),null,'a 13-character pm does not fit a 19-character account');
  assert.equal(decodeByteMarketAccount({owner:BYTE_PROGRAM,data:data.subarray(0,321)},2,pm),null,'another size for that pm');
});
