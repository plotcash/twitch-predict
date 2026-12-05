import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {Keypair,VersionedTransaction} from '@solana/web3.js';
import {BytePartnerClient} from '../src/markets/byte/partner-client.js';
import {BYTE_PROGRAM,associatedTokenAddress} from '../src/markets/byte/program.js';
import {runByteEvidence} from '../scripts/byte-devnet-evidence.js';
import {byteFixture} from './fixtures/byte-transport.js';

const DAY=86_400_000;

// Local stand-in for RPC simulation: reports the program's cap errors for a PlaceBetToken.
function withSimulation(fixture:ReturnType<typeof byteFixture>){
  return {...fixture.connection,async simulateTransaction(tx:VersionedTransaction){
    const keys=tx.message.staticAccountKeys.map(key=>key.toBase58());
    const ix=tx.message.compiledInstructions.find(entry=>keys[entry.programIdIndex]===BYTE_PROGRAM)!;
    const data=Buffer.from(ix.data),amount=data.readBigUInt64LE(9);
    const market=fixture.state.markets.find(m=>m.chain.market===keys[ix.accountKeyIndexes[0]])!;
    const maxBet=BigInt(fixture.state.config?.maxBet??25_000_000),maxPool=BigInt(fixture.state.config?.maxPool??500_000_000);
    const code=amount>maxBet?6015:market.total+amount>maxPool?6016:null;
    return {value:{err:code===null?null:{InstructionError:[0,{Custom:code}]},logs:code===null?[]:[`Program log: custom program error: ${code}`]}};
  }};
}

function fakeIo(){
  const prompts:string[]=[],written:string[]=[];
  return {prompts,written,io:{async prompt(question:string){prompts.push(question);return question.startsWith('FIAT')?'order-1':'';},async write(md:string){written.push(md);}}};
}

function setup(state:Parameters<typeof byteFixture>[0]={}){
  const fixture=byteFixture(state),keypair=Keypair.generate(),wallet=keypair.publicKey.toBase58();
  fixture.state.balances[associatedTokenAddress(wallet)]=10_000_000n;
  fixture.state.balances[wallet]=1_000_000_000n;
  const partner=new BytePartnerClient({key:fixture.key,fetch:fixture.fetch});
  return {fixture,keypair,wallet,partner,connection:withSimulation(fixture)};
}

const posts=(calls:string[])=>calls.filter(call=>call.startsWith('POST'));

test('aborts before any POST when the RPC genesis is not devnet',async()=>{
  const {fixture,keypair,wallet,partner,connection}=setup();
  const {io,written}=fakeIo();
  await assert.rejects(runByteEvidence({partner,connection:{...connection,getGenesisHash:async()=>Keypair.generate().publicKey.toBase58()},io,wallet,keypair,now:()=>Date.now()+DAY}),/genesis/i);
  assert.deepEqual(posts(fixture.state.calls),[]);
  assert.deepEqual(written,[]);
});

test('aborts before any POST when the public Byte config contradicts the pinned one',async()=>{
  const {fixture,keypair,wallet,partner,connection}=setup({config:{mint:Keypair.generate().publicKey.toBase58()}});
  const {io}=fakeIo();
  await assert.rejects(runByteEvidence({partner,connection,io,wallet,keypair,now:()=>Date.now()+DAY}),/config/i);
  assert.deepEqual(posts(fixture.state.calls),[]);
  assert.ok(fixture.state.calls.includes('GET /api/bets/open'));
});

test('the full keypair run reports both journeys with signatures, balances and fees',async()=>{
  const {fixture,keypair,wallet,partner,connection}=setup();
  const {io,written,prompts}=fakeIo();
  const md=await runByteEvidence({partner,connection,io,wallet,keypair,now:()=>Date.now()+DAY});
  assert.deepEqual(written,[md]);
  assert.ok(prompts.some(prompt=>prompt.startsWith('FIAT')&&prompt.includes(wallet)));
  assert.match(md,/^# Byte USDC devnet evidence/);
  assert.match(md,/devnet evidence/i);

  // Creation, retry with the same Idempotency-Key, and no duplicate.
  const [a,b]=fixture.state.markets;
  assert.equal(fixture.state.markets.length,2);
  assert.equal(posts(fixture.state.calls).filter(call=>call==='POST /api/partner/markets').length,3);
  assert.ok(md.includes(a.id)&&md.includes(a.chain.market)&&md.includes(associatedTokenAddress(a.chain.market)));
  assert.match(md,/did not duplicate/i);
  assert.equal(a.status,'resolved');
  assert.equal(b.status,'invalid');

  const section=(title:string)=>{const start=md.indexOf(`## ${title}`);assert.ok(start>=0,`missing section ${title}`);const end=md.indexOf('\n## ',start+1);return md.slice(start,end<0?undefined:end);};
  const journey=section('FIAT → USDC → bet → resolution → payout');
  const refund=section('Invalidation refund');
  const caps=section('Caps');

  // Four transactions: bet A, ClaimToken A, bet B, ClaimToken (refund) B. Each one is reported with its fee.
  const signatures=[...fixture.state.transactions.keys()];
  assert.equal(signatures.length,4);
  assert.ok(journey.includes(signatures[0])&&journey.includes(signatures[1]));
  assert.ok(refund.includes(signatures[2])&&refund.includes(signatures[3]));
  assert.ok(journey.includes('order-1'));
  assert.ok(journey.includes(wallet));
  assert.match(journey,/\| 5000 \|/);
  assert.match(refund,/\| 5000 \|/);

  // Balances before and after: bet 1 USDC, rent 1906800 lamports, fee 5000 lamports.
  assert.ok(journey.includes('10.000000 USDC')&&journey.includes('9.000000 USDC'));
  assert.ok(journey.includes('1.000000000 SOL')&&journey.includes('0.998088200 SOL')&&journey.includes('0.999990000 SOL'));
  assert.match(journey,/1906800 lamports/);
  assert.match(journey,/ClaimToken/);
  assert.ok(refund.includes('9.000000 USDC')&&refund.includes('10.000000 USDC'));
  assert.equal(fixture.state.balances[associatedTokenAddress(wallet)],10_000_000n);

  // Caps: max bet + 1 gives 6015; the full pool is not reproducible with this wallet.
  assert.match(caps,/25\.000001 USDC/);
  assert.match(caps,/6015/);
  assert.match(caps,/Not reproducible without 500 USDC/);
});

test('neither the report, the prompts nor the console contain the API key',async()=>{
  const {keypair,wallet,partner,connection}=setup();
  const {io,written,prompts}=fakeIo();
  const logged:string[]=[];
  const original={log:console.log,error:console.error};
  console.log=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{await runByteEvidence({partner,connection,io,wallet,keypair,now:()=>Date.now()+DAY});}
  finally{console.log=original.log;console.error=original.error;}
  for(const text of [...written,...prompts,...logged])assert.ok(!text.includes('byte-test-only'));
  assert.equal(written.length,1);
});
