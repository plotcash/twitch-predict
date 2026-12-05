import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Keypair,Transaction,type Connection,type TransactionInstruction} from '@solana/web3.js';
import type {Analytics} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/cloud/analytics.js';
import type {Database} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/cloud/database.js';
import {initializeManagedIntents} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/cloud/plot/managed-intents.js';
import {reconcileTwitchMarket} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/cloud/plot/twitch.js';
import {createByteUsdcProvider,type ByteRuntime} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/markets/byte-provider.js';
import {BYTE_PROGRAM,BYTE_USDC_MINT,DEVNET_GENESIS,associatedTokenAddress,buildClaimToken,buildPlaceBetToken,createAtaIdempotent} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/markets/byte/program.js';
import {readMarkets} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/markets/read.js';
import {MarketProviders} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/markets/registry.js';
import {byteFixture} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/tests/fixtures/byte-transport.js';
import {fixtureProvider} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/tests/fixtures/provider.js';
import {sqlOptions,withDatabase} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/tests/fixtures/database.js';

type Setup=Parameters<typeof byteFixture>[0];

function runtime(database:Database,connection:unknown,genesis=DEVNET_GENESIS):ByteRuntime{
  return {connection:connection as Connection,sponsorPool:database.pool,genesis,sponsor:Keypair.generate(),
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}}};
}

async function harness(database:Database,initial:Setup={},o:{analytics?:Analytics;fetch?:typeof fetch}={}){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(initial),clock={now:Date.now()};
  const provider=createByteUsdcProvider({database,key:fixture.key,runtime:runtime(database,fixture.connection),env:{},fetch:o.fetch??fixture.fetch,now:()=>clock.now,analytics:o.analytics});
  const later=()=>{clock.now+=4_000;}; // past the 3 s market cache
  /** Registers a Byte market in Plot and creates it on Byte through the provider lifecycle. */
  const market=async(prediction:string)=>{
    const close=new Date(clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,
    [database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
    const pm=await provider.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    assert.match(pm,/^pm_/);
    const m=fixture.state.markets.find(entry=>entry.id===pm)!;
    m.closeMs=close.getTime();
    return m;
  };
  /** A bet the wallet signs and the fixture lands, stored as the managed intent the server verified. */
  const bet=async(bettor:Keypair,account:string,option:number,amount:bigint,nonce:bigint,status='confirmed')=>{
    const wallet=bettor.publicKey.toBase58(),ix=buildPlaceBetToken({market:account,bettor:wallet,option,amount,nonce,minWeight:0n});
    if(status==='confirmed'){
      fixture.state.balances[associatedTokenAddress(wallet)]=(fixture.state.balances[associatedTokenAddress(wallet)]??0n)+amount;
      await send([ix],bettor);
    }
    await intent(wallet,ix,status);
  };
  const intent=async(wallet:string,ix:TransactionInstruction,status:string)=>{
    await database.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status)
      VALUES($1,'user',$2,'hash',$3,'place_prediction',$4,$5,$6,now(),now()+interval '5 minutes',$7)`,
    [randomUUID(),randomUUID(),wallet,ix.programId.toBase58(),ix.data.toString('base64'),JSON.stringify(ix.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable}))),status]);
  };
  const send=async(instructions:TransactionInstruction[],payer:Keypair)=>{
    const tx=new Transaction({feePayer:payer.publicKey,...await fixture.connection.getLatestBlockhash()}).add(...instructions);
    tx.sign(payer);
    return fixture.connection.sendRawTransaction(tx.serialize());
  };
  /** The claim Byte (or Plot's fallback) sends: funds go to the bettor's token account. */
  const claim=async(account:string,bettor:Keypair,nonce:bigint)=>{
    const sponsor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
    await send([createAtaIdempotent(sponsor.publicKey.toBase58(),wallet),buildClaimToken({market:account,bettor:wallet,nonce,rentPayer:wallet})],sponsor);
  };
  const position=async(bettor:Keypair,prediction:string)=>(await provider.account(bettor.publicKey.toBase58(),[{broadcaster:'b1',prediction}])).positions[0];
  return {fixture,clock,provider,later,market,bet,intent,claim,position};
}

test('createByteUsdcProvider requires devnet and makes no network call to construct',sqlOptions,()=>withDatabase(async database=>{
  const fixture=byteFixture();
  let fetched=0;
  const counting=(async(...args:Parameters<typeof fetch>)=>{fetched++;return fixture.fetch(...args);}) as typeof fetch;
  assert.throws(()=>createByteUsdcProvider({database,key:fixture.key,runtime:runtime(database,fixture.connection,'localnet-genesis'),env:{},fetch:counting}),/devnet/);
  const provider=createByteUsdcProvider({database,key:fixture.key,runtime:runtime(database,fixture.connection),env:{},fetch:counting});
  assert.equal(fetched,0);
  assert.deepEqual(fixture.state.calls,[]);
  assert.deepEqual(provider.config,{id:'byte-usdc-devnet',network:'devnet',asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},execution:'solana',program:BYTE_PROGRAM,mint:BYTE_USDC_MINT});
  assert.ok(!JSON.stringify(provider.config).includes(fixture.key));
  assert.deepEqual(provider.packages(),{offers:[]});
  await assert.rejects(provider.invoke('order.create',{id:'u',wallet:'w',twitch:null,isStreamer:false},{body:{}}),(error:Error&{status?:number})=>error.status===404);
  assert.throws(()=>provider.managedWalletConfig(),(error:Error&{status?:number})=>error.status===404);
  await assert.rejects(provider.onramp('w',{package:'plot-1000',receiptEmail:'a@example.com'}),(error:Error&{status?:number})=>error.status===404);
  await provider.close();
}));

test('marketView reports the Byte venue, its limits and the mapped phase',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{config:{maxBet:20_000_000,maxPool:400_000_000}});
  const m=await h.market('view');
  Object.assign(m,{pools:[300_000n,0n],total:300_000n});
  h.later();
  const view=await h.provider.marketView('b1','view');
  assert.deepEqual(view,{chainStatus:'open',options:[{id:'o1',optionIndex:0,stake:'300000'},{id:'o2',optionIndex:1,stake:'0'}],
    streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,
    venue:{by:'Byte',account:m.chain.market,minBet:'100000',maxBet:'20000000',maxPool:'400000000'}});
  const [listed]=await readMarkets(database,new MarketProviders(h.provider));
  assert.deepEqual(listed.venue,view.venue);
  assert.equal(listed.chainStatus,'open');
  assert.equal(listed.asset?.symbol,'USDC');
  h.clock.now=m.closeMs;h.later();
  assert.equal((await h.provider.marketView('b1','view')).chainStatus,'locked');
  Object.assign(m,{status:'resolved',winner:0});h.later();
  assert.equal((await h.provider.marketView('b1','view')).chainStatus,'resolved');
  Object.assign(m,{status:'invalid',winner:null});h.later();
  assert.equal((await h.provider.marketView('b1','view')).chainStatus,'canceled');
  assert.equal((await h.provider.paymentBalance(Keypair.generate().publicKey.toBase58())),'0');
  assert.ok(await h.provider.blockhash());
}));

test('account sums verified Byte intents into one position per market',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('account');
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  assert.deepEqual(await h.provider.account(wallet,[{broadcaster:'b1',prediction:'account'}]),{wallet,balance:'0',readStatus:'finalized',positions:[]});
  await h.bet(bettor,m.chain.market,1,200_000n,0n);
  await h.bet(bettor,m.chain.market,1,300_000n,1n);
  h.fixture.state.balances[associatedTokenAddress(wallet)]=1_250_000n;
  // A prepared or failed intent never counts, nor does another wallet's.
  await h.intent(wallet,buildPlaceBetToken({market:m.chain.market,bettor:wallet,option:1,amount:900_000n,nonce:2n,minWeight:0n}),'prepared');
  await h.bet(Keypair.generate(),m.chain.market,0,400_000n,0n);
  h.later();
  assert.deepEqual(await h.provider.account(wallet,[{broadcaster:'b1',prediction:'account'}]),{wallet,balance:'1250000',readStatus:'finalized',
    positions:[{marketId:'b1:account',optionId:'o2',optionIndex:1,sequence:'2',stake:'500000',payout:null,claimed:false,chainStatus:'open'}]});
  await h.bet(bettor,m.chain.market,1,100_000n,2n,'submitted');
  const confirming=await h.provider.account(wallet,[{broadcaster:'b1',prediction:'account'}]);
  assert.equal(confirming.readStatus,'confirming');
  assert.equal(confirming.positions[0].stake,'600000');
  assert.equal(confirming.positions[0].sequence,'3');
}));

test('delivery states come from closed bet accounts and the USDC received',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const resolved=await h.market('resolved'),voided=await h.market('voided');
  const winner=Keypair.generate(),loser=Keypair.generate();
  await h.bet(winner,resolved.chain.market,1,1_000_000n,0n);
  await h.bet(loser,resolved.chain.market,0,3_000_000n,0n);
  await h.bet(winner,voided.chain.market,0,2_000_000n,0n);
  Object.assign(resolved,{status:'resolved',winner:1});
  Object.assign(voided,{status:'invalid'});
  h.later();
  assert.deepEqual(await h.position(winner,'resolved'),{marketId:'b1:resolved',optionId:'o2',optionIndex:1,sequence:'1',stake:'1000000',payout:null,claimed:false,chainStatus:'resolved'},'won, payout pending');
  assert.deepEqual(await h.position(loser,'resolved'),{marketId:'b1:resolved',optionId:'o1',optionIndex:0,sequence:'1',stake:'3000000',payout:'0',claimed:true,chainStatus:'resolved'},'lost');
  assert.deepEqual(await h.position(winner,'voided'),{marketId:'b1:voided',optionId:'o1',optionIndex:0,sequence:'1',stake:'2000000',payout:'2000000',claimed:false,chainStatus:'canceled'},'voided, refund pending');
  await h.claim(resolved.chain.market,winner,0n);
  await h.claim(voided.chain.market,winner,0n);
  h.later();
  const paid=await h.position(winner,'resolved');
  assert.equal(paid.payout,'4000000','won, the observed USDC delta');
  assert.equal(paid.claimed,true);
  const refunded=await h.position(winner,'voided');
  assert.equal(refunded.payout,'2000000','voided, refunded');
  assert.equal(refunded.claimed,true);
}));

test('readMarkets lists a market of an unregistered provider without chain data',sqlOptions,()=>withDatabase(async database=>{
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id)
    VALUES($1,'b1','ghost','streamer','["0","1"]',now()+interval '1 hour',now()+interval '2 hours','retired-provider')`,[database.namespace]);
  const [market]=await readMarkets(database,new MarketProviders(fixtureProvider()));
  assert.equal(market.providerId,'retired-provider');
  assert.equal(market.asset,null);
  assert.equal(market.chainStatus,null);
  assert.equal(market.venue,null);
  assert.match(market.marketIdentity,/^[0-9a-f]{64}$/);
  assert.ok(market.options.every(option=>option.stake===null));
}));

test('readMarkets lists a Byte market without chain data when Byte is down',sqlOptions,()=>withDatabase(async database=>{
  const down=(async()=>{throw new TypeError('fetch failed');}) as typeof fetch;
  const h=await harness(database,{},{fetch:down});
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,provider_market_id)
    VALUES($1,'b1','down','streamer','["0","1"]',now()+interval '1 hour',now()+interval '2 hours','byte-usdc-devnet','pm_down')`,[database.namespace]);
  const [market]=await readMarkets(database,new MarketProviders(fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'}}),[h.provider]));
  assert.equal(market.providerId,'byte-usdc-devnet');
  assert.equal(market.chainStatus,null);
  assert.equal(market.venue,null);
  assert.equal(market.asset?.symbol,'USDC');
}));

test('the provider lifecycle alerts the operator without the key and reports an ambiguous create',sqlOptions,()=>withDatabase(async database=>{
  const facts:{event:string;properties:unknown}[]=[];
  const analytics={enabled:true,fact:(event:string,properties:unknown)=>facts.push({event,properties})} as unknown as Analytics;
  const h=await harness(database,{failNext:{create:'timeout'}},{analytics});
  const logged:string[]=[],original=console.error;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{
    const close=new Date(h.clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,'b1','lost','streamer-wallet','["o1","o2"]',$2,$3,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,[database.namespace,close,new Date(close.getTime()+3_600_000)]);
    const row=(await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,'lost'])).rows[0];
    assert.equal(await reconcileTwitchMarket(database.pool,database.namespace,h.provider.lifecycle,row as Parameters<typeof reconcileTwitchMarket>[3],h.clock.now),'submitted');
  }finally{console.error=original;}
  assert.deepEqual(logged.map(line=>JSON.parse(line)),[{event:'byte_create_ambiguous',broadcaster:'b1',prediction:'lost'}]);
  assert.ok(!logged.join('').includes(h.fixture.key));
  assert.deepEqual(facts,[{event:'market_create_ambiguous',properties:{market_id:'b1:lost'}}]);
}));

test('REPRO two bets of one bettor claimed in one transaction',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const resolved=await h.market('r2');
  const winner=Keypair.generate(),loser=Keypair.generate(),w=winner.publicKey.toBase58();
  await h.bet(winner,resolved.chain.market,1,1_000_000n,0n);
  await h.bet(winner,resolved.chain.market,1,1_000_000n,1n);
  await h.bet(loser,resolved.chain.market,0,3_000_000n,0n);
  Object.assign(resolved,{status:'resolved',winner:1});
  h.later();
  const before=h.fixture.state.balances[associatedTokenAddress(w)]??0n;
  const sponsor=Keypair.generate(),sp=sponsor.publicKey.toBase58();
  const tx=new Transaction({feePayer:sponsor.publicKey,...await h.fixture.connection.getLatestBlockhash()}).add(
    createAtaIdempotent(sp,w),buildClaimToken({market:resolved.chain.market,bettor:w,nonce:0n,rentPayer:w}),
    createAtaIdempotent(sp,w),buildClaimToken({market:resolved.chain.market,bettor:w,nonce:1n,rentPayer:w}));
  tx.sign(sponsor);await h.fixture.connection.sendRawTransaction(tx.serialize());
  h.later();
  const received=(h.fixture.state.balances[associatedTokenAddress(w)]??0n)-before;
  const p=await h.position(winner,'r2');
  console.log('RECEIVED on chain',received.toString(),'SHOWN payout',p.payout);
}));
