import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {Keypair,VersionedTransaction} from '@solana/web3.js';
import {BytePartnerClient} from '../src/markets/byte/partner-client.js';
import {BYTE_PROGRAM,associatedTokenAddress} from '../src/markets/byte/program.js';
import {BYTE_ESCROW} from '../src/markets/byte/incentive.js';
import {DEFAULT_INCENTIVE_OUT,runByteEvidence,runByteIncentiveEvidence} from '../scripts/byte-devnet-evidence.js';
import {byteFixture} from './fixtures/byte-transport.js';

const DAY=86_400_000;
const STREAMER=Keypair.generate().publicKey.toBase58();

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

// Byte as the fixture: totals on every market; a registered transfer counts once per signature.
function incentiveSetup(){
  const base=setup({quote:{open:true,min:500_000n,room:5_000_000n,max:null,deadline:Date.now()+3_600_000}});
  const counted=new Set<string>();
  const fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    const response=await base.fixture.fetch(input,init);
    for(const market of base.fixture.state.markets)market.incentiveTotals??=[0n,0n];
    const add=/^\/api\/partner\/markets\/([^/]+)\/incentives$/.exec(new URL(String(input)).pathname);
    if(add&&response.ok){
      const {option,tx}=JSON.parse(String(init?.body)) as {option:number;tx:string};
      const market=base.fixture.state.markets.find(m=>m.id===add[1])!;
      if(!counted.has(tx)){counted.add(tx);market.incentiveTotals=(market.incentiveTotals as bigint[]).map((total,i)=>i===option?total+1_000_000n:total);}
    }
    return response;
  }) as typeof globalThis.fetch;
  return {...base,partner:new BytePartnerClient({key:base.fixture.key,fetch})};
}

test('incentive step records totals before and after, the transfer, the partner response without the key and the resubmission',async()=>{
  const {fixture,keypair,wallet,partner,connection}=incentiveSetup();
  const {io,written,prompts}=fakeIo();
  const md=await runByteIncentiveEvidence({partner,connection,io,wallet,keypair,now:()=>Date.now()+DAY,incentiveWallet:STREAMER});
  assert.equal(DEFAULT_INCENTIVE_OUT,'.humanlayer/tasks/issue-111-byte-incentives/08-evidencia-devnet.md');
  assert.deepEqual(written,[md]);
  assert.match(md,/^# Byte bounties devnet evidence/);
  const [market]=fixture.state.markets;
  assert.equal(fixture.state.markets.length,1);
  assert.equal(market.currency,'usdc');
  assert.ok(md.includes(market.id));

  // Bounties go to the streamer's wallet, and Byte takes them only once that side has a bet.
  assert.equal(market.incentiveWallet,STREAMER);
  assert.ok(md.includes(STREAMER));
  // A 1 USDC bet on the backed option, then one transferChecked of 1 USDC to the escrow's USDC account, both signed by the evidence keypair.
  const signatures=[...fixture.state.transactions.keys()];
  assert.equal(signatures.length,2);
  const [bet,signature]=signatures;
  assert.ok(md.includes(bet));
  assert.match(md,/PlaceBetToken on the backed option/);
  assert.ok(md.includes(signature));
  assert.equal(fixture.state.balances[associatedTokenAddress(wallet)],8_000_000n);
  assert.equal(fixture.state.balances[associatedTokenAddress(BYTE_ESCROW)],1_000_000n);

  // Registered with the partner route, then the same signature and key again: Byte counts it once.
  assert.equal(fixture.state.incentiveCalls,2);
  assert.deepEqual(fixture.state.incentiveRequests?.map(r=>[r.pm,r.option,r.tx]),[[market.id,0,signature],[market.id,0,signature]]);
  assert.equal(new Set(fixture.state.incentiveRequests?.map(r=>r.idempotencyKey)).size,1);
  assert.match(md,/POST \/api\/partner\/markets\/pm_[^/]+\/incentives/);
  assert.match(md,/accepted \(2xx\)/);
  assert.match(md,/incentiveTotals before \| [^|]*\| Yes 0\.000000 USDC · No 0\.000000 USDC/);
  assert.match(md,/incentiveTotals after registration \| [^|]*\| Yes 1\.000000 USDC · No 0\.000000 USDC/);
  assert.match(md,/incentiveTotals after resubmission \| [^|]*\| Yes 1\.000000 USDC · No 0\.000000 USDC/);
  assert.match(md,/not duplicated/i);
  assert.match(md,/incentive-quote/);
  assert.match(md,/min 0\.500000 USDC/);

  // Resolved with the backed option winning, and where the funds are afterwards.
  assert.equal(market.status,'resolved');
  assert.match(md,/## Funds after (resolution|invalidation)/);
  assert.match(md,/Escrow USDC/);
  assert.match(md,/Incentive wallet \(streamer\) USDC/);
  assert.ok(md.includes(associatedTokenAddress(BYTE_ESCROW)));

  for(const text of [...written,...prompts])assert.ok(!text.includes(fixture.key));
});

test('the incentive step aborts before any POST when the RPC genesis is not devnet',async()=>{
  const {fixture,keypair,wallet,partner,connection}=incentiveSetup();
  const {io,written}=fakeIo();
  await assert.rejects(runByteIncentiveEvidence({partner,connection:{...connection,getGenesisHash:async()=>Keypair.generate().publicKey.toBase58()},io,wallet,keypair,now:()=>Date.now()+DAY,incentiveWallet:STREAMER}),/genesis/i);
  assert.deepEqual(posts(fixture.state.calls),[]);
  assert.deepEqual(written,[]);
});

test('the incentive step aborts before any POST when Byte reports another escrow',async()=>{
  const {fixture,keypair,wallet,partner,connection}=incentiveSetup();
  fixture.state.escrow=Keypair.generate().publicKey.toBase58();
  const {io,written}=fakeIo();
  await assert.rejects(runByteIncentiveEvidence({partner,connection,io,wallet,keypair,now:()=>Date.now()+DAY,incentiveWallet:STREAMER}),/escrow/i);
  assert.deepEqual(posts(fixture.state.calls),[]);
  assert.deepEqual(written,[]);
});
