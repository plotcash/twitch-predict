import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Keypair,Transaction,type Connection} from '@solana/web3.js';
import type {Database} from '../src/cloud/database.js';
import {cloudApp} from '../src/cloud/app.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {payFinishedMarkets,reconcileTwitchMarket} from '../src/cloud/plot/twitch.js';
import {RESYNC_WALLETS_PER_CYCLE,createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {DEVNET_GENESIS,associatedTokenAddress,buildPlaceBetToken} from '../src/markets/byte/program.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';

// #175: Byte's pools come from its own index, which counts a confirmed bet late, or never while its RPC is rate limited.

async function harness(database:Database,initial:Parameters<typeof byteFixture>[0]){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(initial),clock={now:Date.now()};
  const provider=createByteUsdcProvider({database,key:fixture.key,env:{},fetch:fixture.fetch,now:()=>clock.now,
    runtime:{connection:fixture.connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
      rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}}}});
  const key=(prediction:string)=>[database.namespace,'b1',prediction];
  const market=async(prediction:string)=>{
    const close=new Date(clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,$2,$3,'streamer-wallet','["o1","o2"]',$4,$5,'Who wins?','{"o1":"Sí","o2":"No"}'::jsonb,'byte-usdc-devnet')`,[...key(prediction),close,new Date(close.getTime()+3_600_000)]);
    const pm=await provider.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    const m=fixture.state.markets.find(entry=>entry.id===pm)!;
    m.closeMs=close.getTime();
    return m;
  };
  /** A bet the wallet lands on-chain and Plot verified as confirmed, as a managed wallet's bet ends. */
  const bet=async(bettor:Keypair,account:string,option:number,amount:bigint)=>{
    const wallet=bettor.publicKey.toBase58(),ix=buildPlaceBetToken({market:account,bettor:wallet,option,amount,nonce:0n,minWeight:0n});
    fixture.state.balances[associatedTokenAddress(wallet)]=(fixture.state.balances[associatedTokenAddress(wallet)]??0n)+amount;
    const tx=new Transaction({feePayer:bettor.publicKey,...await fixture.connection.getLatestBlockhash()}).add(ix);
    tx.sign(bettor);
    const signature=await fixture.connection.sendRawTransaction(tx.serialize());
    await database.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status,signature)
      VALUES($1,'user',$2,'hash',$3,'place_prediction',$4,$5,$6,now(),now()+interval '5 minutes','confirmed',$7)`,
    [randomUUID(),randomUUID(),wallet,ix.programId.toBase58(),ix.data.toString('base64'),JSON.stringify(ix.keys.map(entry=>({pubkey:entry.pubkey.toBase58(),isSigner:entry.isSigner,isWritable:entry.isWritable}))),signature]);
  };
  const row=async(prediction:string)=>(await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',key(prediction))).rows[0];
  const cycle=async(prediction:string)=>reconcileTwitchMarket(database.pool,database.namespace,provider.lifecycle,await row(prediction) as Parameters<typeof reconcileTwitchMarket>[3],clock.now);
  const later=(ms=4_000)=>{clock.now+=ms;}; // past the 3 s market cache
  const calls=(suffix:string)=>fixture.state.calls.filter(call=>call.endsWith(suffix)).length;
  const usdc=(bettor:Keypair)=>fixture.state.balances[associatedTokenAddress(bettor.publicKey.toBase58())]??0n;
  /** The payout worker, once the grace Byte has to pay on its own is over. */
  const pay=async(prediction:string)=>{
    await database.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now()-interval '11 minutes' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3",key(prediction));
    await payFinishedMarkets(database.pool,database.namespace,provider.lifecycle);
    return row(prediction);
  };
  /** The pools Byte's partner API answers for a market. */
  const byteSays=async(pm:string)=>((await (await fixture.fetch(`https://app.bytearena.fun/api/partner/markets/${pm}`,{headers:{authorization:`Bearer ${fixture.key}`}})).json()) as {market:{pools:number[]}}).market.pools;
  const position=async(bettor:Keypair,prediction:string)=>(await provider.account(bettor.publicKey.toBase58(),[{broadcaster:'b1',prediction}])).positions[0];
  return {fixture,clock,provider,market,bet,row,cycle,later,calls,usdc,pay,byteSays,position,key};
}

test('a confirmed bet Byte has not indexed shows in the pool and the market resolves instead of being canceled as empty',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck'});
  const m=await h.market('lagging');
  const yes=Keypair.generate(),no=Keypair.generate();
  await h.bet(yes,m.chain.market,0,1_000_000n);
  await h.bet(no,m.chain.market,1,500_000n);
  h.later();
  assert.deepEqual(await h.byteSays(m.id),[0,0],'Byte still reports an empty pool');
  const view=await h.provider.marketView('b1','lagging');
  assert.deepEqual(view.options.map(option=>option.stake),['1000000','500000']);
  assert.deepEqual(await h.provider.lifecycle.read('b1','lagging'),{phase:'open',pool:1_500_000n,sides:2});

  await database.query("UPDATE plot_private.plot_twitch_markets SET phase='resolved',winner='o1' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3",h.key('lagging'));
  h.clock.now=m.closeMs;
  assert.equal(await h.cycle('lagging'),'submitted');
  assert.equal(h.calls(`/${m.id}/invalidate`),0,'never canceled as a market without bets');
  assert.equal(h.calls(`/${m.id}/resolve`),1);
  assert.equal(m.status,'resolved');
}));

test('the worker syncs Byte again until its pool counts the confirmed bets, at most every 30 s',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck'});
  const m=await h.market('resync');
  const viewer=Keypair.generate();
  await h.bet(viewer,m.chain.market,0,1_000_000n);
  const syncs=()=>h.calls(`/${m.id}/chain-sync?wallet=${viewer.publicKey.toBase58()}`);
  await h.provider.reconcileSubmitted!(async()=>true);
  assert.equal(syncs(),1,'Byte misses the bet: synced again');
  assert.deepEqual(m.indexed?.pools,[0n,0n],'its RPC still fails');
  h.later(10_000);
  await h.provider.reconcileSubmitted!(async()=>true);
  assert.equal(syncs(),1,'not before 30 s');

  h.fixture.state.lagIndex=true;
  h.later(30_000);
  await h.provider.reconcileSubmitted!(async()=>true);
  assert.equal(syncs(),2);
  assert.deepEqual(await h.byteSays(m.id),[1_000_000,0],'Byte counts it now');
  h.later(30_000);
  await h.provider.reconcileSubmitted!(async()=>true);
  assert.equal(syncs(),2,'nothing left to sync');
}));

test('a single managed bet Byte has not indexed is refunded when Plot cancels the market at close',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck'});
  const m=await h.market('one-sided');
  const viewer=Keypair.generate();
  await h.bet(viewer,m.chain.market,0,1_000_000n);
  assert.equal(h.usdc(viewer),0n);
  h.later();
  assert.equal(await h.cycle('one-sided'),'waiting','open with a bet: nothing to do before the close');
  h.clock.now=m.closeMs;
  assert.equal(await h.cycle('one-sided'),'submitted');
  assert.equal(h.calls(`/${m.id}/invalidate`),1,'bets on one option only: canceled');
  h.later();
  assert.equal(await h.cycle('one-sided'),'settled');
  const paid=await h.pay('one-sided');
  assert.ok(paid.payouts_settled_at,'nothing left owed');
  assert.equal(h.usdc(viewer),1_000_000n,'the viewer got the bet back');
  assert.deepEqual(await h.position(viewer,'one-sided'),{marketId:'b1:one-sided',optionId:'o1',optionIndex:0,sequence:'1',stake:'1000000',payout:'1000000',claimed:true,chainStatus:'canceled'});
}));

test('Byte voids a market but its transaction fails on-chain: no claim is sent, the operator is told, and the refund lands once Byte settles',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck',failSettle:true});
  const m=await h.market('stuck');
  const viewer=Keypair.generate();
  await h.bet(viewer,m.chain.market,0,1_000_000n);
  h.clock.now=m.closeMs;
  assert.equal(await h.cycle('stuck'),'submitted');
  h.later();
  assert.equal(await h.cycle('stuck'),'settled');
  assert.equal(m.status,'invalid');
  assert.equal(m.chain.settled,false);

  const logged:string[]=[],original=console.error,sent=h.fixture.state.transactions.size;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  let first;
  try{
    first=await h.pay('stuck');
    await database.query('UPDATE plot_private.plot_twitch_markets SET payouts_retry_at=NULL WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',h.key('stuck'));
    await h.pay('stuck');
  }finally{console.error=original;}
  assert.equal(first.payouts_settled_at,null,'still owed');
  assert.equal(first.payouts_attempts,1);
  assert.equal(h.fixture.state.transactions.size,sent,'no claim that could not land');
  assert.deepEqual(logged.map(line=>JSON.parse(line)),[{event:'byte_settle_pending',broadcaster:'b1',prediction:'stuck',pm:m.id}],'logged once per market and state');
  assert.equal(h.usdc(viewer),0n);

  // Byte's authority settles it on-chain later.
  delete m.chainStatus;
  await database.query('UPDATE plot_private.plot_twitch_markets SET payouts_retry_at=NULL WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',h.key('stuck'));
  const paid=await h.pay('stuck');
  assert.ok(paid.payouts_settled_at);
  assert.equal(h.usdc(viewer),1_000_000n);
}));

test('a market account the RPC fails to read at the close never makes Plot cancel a market Byte reports empty',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck'});
  const m=await h.market('rpc-down');
  await h.bet(Keypair.generate(),m.chain.market,0,1_000_000n);
  await h.bet(Keypair.generate(),m.chain.market,1,500_000n);
  const read=h.fixture.connection.getAccountInfo;
  h.fixture.connection.getAccountInfo=async()=>{throw new Error('429 Too Many Requests');};
  h.clock.now=m.closeMs+4_000;
  await assert.rejects(h.cycle('rpc-down'),/429/);
  assert.equal(h.calls(`/${m.id}/invalidate`),0);
  assert.deepEqual((await h.provider.marketView('b1','rpc-down')).options.map(option=>option.stake),['0','0'],'a view still shows what Byte reports');
  h.fixture.connection.getAccountInfo=read;
  await database.query("UPDATE plot_private.plot_twitch_markets SET phase='resolved',winner='o2' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3",h.key('rpc-down'));
  assert.equal(await h.cycle('rpc-down'),'submitted');
  assert.equal(h.calls(`/${m.id}/resolve`),1);
  assert.equal(h.calls(`/${m.id}/invalidate`),0);
}));

test('a market account the RPC fails to read never hides a confirmed bet from My bets',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck'});
  const m=await h.market('rpc-account');
  const viewer=Keypair.generate();
  await h.bet(viewer,m.chain.market,0,1_000_000n);
  h.fixture.connection.getAccountInfo=async()=>{throw new Error('429 Too Many Requests');};
  const account=await h.provider.account(viewer.publicKey.toBase58(),[{broadcaster:'b1',prediction:'rpc-account'}]);
  assert.equal(account.readStatus,'finalized');
  assert.deepEqual(account.positions,[{marketId:'b1:rpc-account',optionId:'o1',optionIndex:0,sequence:'1',stake:'1000000',payout:null,claimed:false,chainStatus:'open'}]);
}));


test('an undecodable market account alerts in the log and health and never cancels as empty',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck'});
  const m=await h.market('failclosed');
  await h.bet(Keypair.generate(),m.chain.market,0,1_000_000n);
  const original=h.fixture.connection.getAccountInfo;
  h.fixture.connection.getAccountInfo=async(address,...rest)=>{
    const account=await original(address,...rest);
    if(account&&(typeof address==='string'?address:address.toBase58())===m.chain.market){
      const data=Buffer.from(account.data);data[0]^=1;return {...account,data};
    }
    return account;
  };
  h.clock.now=m.closeMs+4_000;
  const logged:string[]=[],previous=console.error;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{await assert.rejects(h.cycle('failclosed'),/could not be decoded/);}
  finally{console.error=previous;}
  assert.equal(h.calls(`/${m.id}/invalidate`),0,'never canceled as a market without bets');
  assert.equal(h.calls(`/${m.id}/resolve`),0);
  const healthLog=logged.map(line=>JSON.parse(line));
  assert.deepEqual(healthLog,[{event:'byte_account_undecodable',broadcaster:'b1',prediction:'failclosed',pm:m.id}]);
  assert.ok(!logged.join('').includes(h.fixture.key));
  await withServer(cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl},fixtureProvider()),async base=>{
    const body=await fetch(base+'/api/health').then(response=>response.json()) as {byteAccountAlert:{error:string;checkedAt:string}|null};
    assert.equal(body.byteAccountAlert?.error,'account_undecodable');
    assert.ok(body.byteAccountAlert?.checkedAt);
    assert.doesNotMatch(JSON.stringify(body),/failclosed|b1/);
  });
}));

test('an undecodable market account is never taken as a single option',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{});
  const m=await h.market('one-sided-layout');
  await h.bet(Keypair.generate(),m.chain.market,0,1_000_000n);
  assert.deepEqual(await h.byteSays(m.id),[1_000_000,0]);
  const original=h.fixture.connection.getAccountInfo;
  h.fixture.connection.getAccountInfo=async(address,...rest)=>{
    const account=await original(address,...rest);
    if(account&&(typeof address==='string'?address:address.toBase58())===m.chain.market){
      const data=Buffer.from(account.data);data[0]^=1;return {...account,data};
    }
    return account;
  };
  h.clock.now=m.closeMs+4_000;
  await assert.rejects(h.cycle('one-sided-layout'),/could not be decoded/);
  assert.equal(h.calls(`/${m.id}/invalidate`),0,'never canceled for a single side');
}));

test('a resolved Byte market and a timeout cancel advance while the RPC is down',sqlOptions,()=>withDatabase(async database=>{
  const resolved=await harness(database,{failSettle:true});
  const market=await resolved.market('resolved-rpc-down');
  Object.assign(market,{status:'resolved',winner:0});
  resolved.fixture.connection.getAccountInfo=async()=>{throw new Error('429 Too Many Requests');};
  resolved.later();
  assert.equal(await resolved.cycle('resolved-rpc-down'),'settled');
  assert.ok((await resolved.row('resolved-rpc-down')).chain_settled_at);

  const timed=await harness(database,{});
  const timeout=await timed.market('timeout-rpc-down');
  Object.assign(timeout,{pools:[300_000n,200_000n],total:500_000n});
  timed.fixture.connection.getAccountInfo=async()=>{throw new Error('429 Too Many Requests');};
  timed.clock.now=new Date((await timed.row('timeout-rpc-down')).timeout_at).getTime();
  assert.equal(await timed.cycle('timeout-rpc-down'),'submitted');
  assert.equal(timed.calls(`/${timeout.id}/invalidate`),1);
}));

test('a missing market account is not an undecodable one and falls back to Byte\'s pools',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{});
  const m=await h.market('missing-account');
  await h.bet(Keypair.generate(),m.chain.market,0,1_000_000n);
  h.fixture.state.accounts.delete(m.chain.market);
  h.later();
  const logged:string[]=[],previous=console.error;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{
    assert.deepEqual(await h.provider.lifecycle.read('b1','missing-account'),{phase:'open',pool:1_000_000n,sides:1});
  }finally{console.error=previous;}
  assert.deepEqual(logged,[],'a missing account is not undecodable');
}));

test('a market canceled on Twitch advances while the RPC is down, before its timeout',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{});
  const m=await h.market('twitch-canceled');
  Object.assign(m,{pools:[300_000n,200_000n],total:500_000n});
  await database.query("UPDATE plot_private.plot_twitch_markets SET phase='canceled' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3",h.key('twitch-canceled'));
  h.fixture.connection.getAccountInfo=async()=>{throw new Error('429 Too Many Requests');};
  h.later();
  assert.ok(h.clock.now<new Date((await h.row('twitch-canceled')).timeout_at).getTime(),'before timeout_at');
  assert.equal(await h.cycle('twitch-canceled'),'submitted');
  assert.equal(h.calls(`/${m.id}/invalidate`),1);
}));

test('the resync sends at most its cap per cycle, resumes where it stopped and respects the lease',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{lagIndex:'stuck'});
  const m=await h.market('bounded');
  const bettors=Array.from({length:RESYNC_WALLETS_PER_CYCLE+2},()=>Keypair.generate());
  for(const bettor of bettors)await h.bet(bettor,m.chain.market,0,100_000n);
  const syncs=()=>h.fixture.state.calls.filter(call=>call.includes(`/${m.id}/chain-sync?wallet=`));
  await h.provider.reconcileSubmitted!(async()=>true);
  assert.equal(syncs().length,RESYNC_WALLETS_PER_CYCLE,'capped per cycle');
  const first=new Set(syncs().map(call=>call.split('wallet=')[1]));
  assert.equal(first.size,RESYNC_WALLETS_PER_CYCLE);

  h.later(30_000);
  let allowed=3;
  await h.provider.reconcileSubmitted!(async()=>allowed-->0);
  const all=syncs();
  assert.equal(all.length,RESYNC_WALLETS_PER_CYCLE+2,'stops as soon as the lease is gone');
  const unique=new Set(all.map(call=>call.split('wallet=')[1]));
  assert.equal(unique.size,RESYNC_WALLETS_PER_CYCLE+2,'the next cycle notified the wallets left behind, not the first ones again');
}));
