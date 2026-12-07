import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Keypair,Transaction,type Connection,type TransactionInstruction} from '@solana/web3.js';
import type {Analytics} from '../src/cloud/analytics.js';
import type {Database} from '../src/cloud/database.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {reconcileTwitchMarket} from '../src/cloud/plot/twitch.js';
import {createByteUsdcProvider,type ByteRuntime} from '../src/markets/byte-provider.js';
import {BYTE_PROGRAM,BYTE_USDC_MINT,DEVNET_GENESIS,associatedTokenAddress,buildClaimToken,buildPlaceBetToken,createAtaIdempotent} from '../src/markets/byte/program.js';
import {readMarkets} from '../src/markets/read.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

type Setup=Parameters<typeof byteFixture>[0];

function runtime(database:Database,connection:unknown,genesis=DEVNET_GENESIS):ByteRuntime{
  return {connection:connection as Connection,sponsorPool:database.pool,genesis,sponsor:Keypair.generate(),
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}}};
}

async function harness(database:Database,initial:Setup={},o:{analytics?:Analytics;fetch?:typeof fetch;wrapFetch?:(inner:typeof fetch)=>typeof fetch;wrapConnection?:(inner:ReturnType<typeof byteFixture>['connection'])=>unknown}={}){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(initial),clock={now:Date.now()};
  const provider=createByteUsdcProvider({database,key:fixture.key,runtime:runtime(database,o.wrapConnection?.(fixture.connection)??fixture.connection),env:{},fetch:o.fetch??o.wrapFetch?.(fixture.fetch)??fixture.fetch,now:()=>clock.now,analytics:o.analytics});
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
  const bet=async(bettor:Keypair,account:string,option:number,amount:bigint,nonce:bigint,status='confirmed',land=status==='confirmed')=>{
    const wallet=bettor.publicKey.toBase58(),ix=buildPlaceBetToken({market:account,bettor:wallet,option,amount,nonce,minWeight:0n});
    let signature:string|null=null;
    if(land){
      fixture.state.balances[associatedTokenAddress(wallet)]=(fixture.state.balances[associatedTokenAddress(wallet)]??0n)+amount;
      signature=await send([ix],bettor);
    }
    return intent(wallet,ix,status,signature);
  };
  const intent=async(wallet:string,ix:TransactionInstruction,status:string,signature:string|null=null)=>{
    const id=randomUUID();
    await database.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status,signature)
      VALUES($1,'user',$2,'hash',$3,'place_prediction',$4,$5,$6,now(),now()+interval '5 minutes',$7,$8)`,
    [id,randomUUID(),wallet,ix.programId.toBase58(),ix.data.toString('base64'),JSON.stringify(ix.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable}))),status,signature]);
    return id;
  };
  const send=async(instructions:TransactionInstruction[],payer:Keypair)=>{
    const tx=new Transaction({feePayer:payer.publicKey,...await fixture.connection.getLatestBlockhash()}).add(...instructions);
    tx.sign(payer);
    return fixture.connection.sendRawTransaction(tx.serialize());
  };
  /** The claim Byte (or Plot's fallback) sends: funds go to the bettor's token account. */
  const claim=async(account:string,bettor:Keypair,...nonces:bigint[])=>{
    const sponsor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
    await send(nonces.flatMap(nonce=>[createAtaIdempotent(sponsor.publicKey.toBase58(),wallet),buildClaimToken({market:account,bettor:wallet,nonce,rentPayer:wallet})]),sponsor);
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
  // The feed shows the view the worker stored.
  const providers=new MarketProviders(h.provider);
  await marketViewRefresher(database,providers)();
  const [listed]=await readMarkets(database,providers);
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

test('bets claimed together count the USDC of their transaction once',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('batched');
  const winner=Keypair.generate(),loser=Keypair.generate(),ata=associatedTokenAddress(winner.publicKey.toBase58());
  await h.bet(winner,m.chain.market,1,1_000_000n,0n);
  await h.bet(winner,m.chain.market,1,1_000_000n,1n);
  await h.bet(winner,m.chain.market,1,2_000_000n,2n);
  await h.bet(loser,m.chain.market,0,4_000_000n,0n);
  Object.assign(m,{status:'resolved',winner:1});
  const before=h.fixture.state.balances[ata]??0n;
  // Plot's fallback joins up to four claims per transaction: nonces 0 and 1 together, nonce 2 on its own.
  await h.claim(m.chain.market,winner,0n,1n);
  await h.claim(m.chain.market,winner,2n);
  h.later();
  const received=(h.fixture.state.balances[ata]??0n)-before;
  assert.ok(received>0n);
  const paid=await h.position(winner,'batched');
  assert.equal(paid.payout,received.toString(),'the USDC that reached the wallet');
  assert.equal(paid.claimed,true);
  h.later();
  assert.equal((await h.position(winner,'batched')).payout,received.toString(),'the same from the per-address cache');
}));

test('account confirms a submitted bet once its transaction finalizes',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('finalize');
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  // The client that submitted it never came back to reconcile (another device, storage cleared).
  const id=await h.bet(bettor,m.chain.market,0,200_000n,0n,'submitted',true);
  h.later();
  const account=await h.provider.account(wallet,[{broadcaster:'b1',prediction:'finalize'}]);
  assert.equal(account.readStatus,'finalized');
  assert.equal(account.positions[0].stake,'200000');
  const {rows}=await database.pool.query<{status:string}>('SELECT status FROM plot_managed_intents WHERE id=$1',[id]);
  assert.equal(rows[0].status,'confirmed');
}));

test('account reads Byte only for markets with bets, caches their accounts and isolates a failing market',sqlOptions,()=>withDatabase(async database=>{
  const reads=new Map<string,number>(),failing=new Set<string>();
  const h=await harness(database,{},{wrapFetch:inner=>(async(input:string|URL|Request,init?:RequestInit)=>{
    const pm=/^\/api\/partner\/markets\/([^/]+)$/.exec(new URL(String(input)).pathname)?.[1];
    if(pm&&(init?.method??'GET')==='GET'){
      reads.set(pm,(reads.get(pm)??0)+1);
      if(failing.has(pm))return new Response('{"error":"gone"}',{status:404});
    }
    return inner(input,init);
  }) as typeof fetch});
  const old=await h.market('old'),idle=await h.market('idle'),live=await h.market('live');
  const markets=['old','idle','live'].map(prediction=>({broadcaster:'b1',prediction}));
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  await h.bet(bettor,old.chain.market,0,300_000n,0n);
  await h.bet(bettor,live.chain.market,1,500_000n,0n);
  h.later();reads.clear();
  assert.deepEqual((await h.provider.account(Keypair.generate().publicKey.toBase58(),markets)).positions,[]);
  assert.equal(reads.size,0,'no Byte read for a wallet without bets');
  assert.deepEqual((await h.provider.account(wallet,markets)).positions.map(p=>p.marketId),['b1:old','b1:live']);
  assert.equal(reads.get(idle.id),1,'one read to learn the account of a market without bets');

  failing.add(old.id);h.later();reads.clear();
  const account=await h.provider.account(wallet,markets);
  assert.deepEqual(account.positions.map(p=>[p.marketId,p.stake]),[['b1:live','500000']],'a failing market does not take the account down');
  assert.equal(account.readStatus,'confirming','the bets of the failing market are not reported as gone');
  assert.equal(reads.get(idle.id),undefined,'the market account is cached');
}));

test('account reads only markets open when the wallet bet, and retries a failing one after a short pause',sqlOptions,()=>withDatabase(async database=>{
  const reads=new Map<string,number>(),failing=new Set<string>();
  const h=await harness(database,{},{wrapFetch:inner=>(async(input:string|URL|Request,init?:RequestInit)=>{
    const pm=/^\/api\/partner\/markets\/([^/]+)$/.exec(new URL(String(input)).pathname)?.[1];
    if(pm&&(init?.method??'GET')==='GET'){
      reads.set(pm,(reads.get(pm)??0)+1);
      if(failing.has(pm))return new Response('{"error":"down"}',{status:503});
    }
    return inner(input,init);
  }) as typeof fetch});
  // Markets that closed before this wallet ever bet cannot hold its bets: however many there are, Byte is not asked about them.
  for(let i=0;i<20;i++)await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,provider_market_id,created_at)
    VALUES($1,'b1',$2,'streamer','["o1","o2"]',now()-interval '1 day',now()-interval '23 hours','byte-usdc-devnet',$3,now()-interval '2 days')`,[database.namespace,`past${i}`,`pm_past${i}`]);
  const live=await h.market('live');
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  await h.bet(bettor,live.chain.market,1,500_000n,0n);
  const markets=(await database.query<{broadcaster:string;prediction:string}>('SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1',[database.namespace])).rows;
  h.later();reads.clear();
  const first=await h.provider.account(wallet,markets);
  assert.deepEqual(first.positions.map(p=>p.marketId),['b1:live']);
  assert.equal(first.readStatus,'finalized');
  assert.deepEqual([...reads.keys()],[live.id],'only the market the bet could be in');

  failing.add(live.id);h.later();reads.clear();
  const down=await h.provider.account(wallet,markets);
  assert.deepEqual(down.positions,[]);
  assert.equal(down.readStatus,'confirming','a bet Byte could not read is not reported as gone');
  assert.equal(reads.get(live.id),1);
  h.later();
  assert.equal((await h.provider.account(wallet,markets)).readStatus,'confirming');
  assert.equal(reads.get(live.id),1,'a failure is not asked again right away');

  failing.delete(live.id);h.clock.now+=30_000;
  const back=await h.provider.account(wallet,markets);
  assert.equal(reads.get(live.id),2,'asked again after the pause');
  assert.equal(back.readStatus,'finalized');
  assert.deepEqual(back.positions.map(p=>[p.marketId,p.stake]),[['b1:live','500000']]);
}));

test('account stays final when Byte fails only for markets without bets of the wallet',sqlOptions,()=>withDatabase(async database=>{
  const failing=new Map<string,number>();
  const h=await harness(database,{},{wrapFetch:inner=>(async(input:string|URL|Request,init?:RequestInit)=>{
    const pm=/^\/api\/partner\/markets\/([^/]+)$/.exec(new URL(String(input)).pathname)?.[1];
    const status=pm&&(init?.method??'GET')==='GET'?failing.get(pm):undefined;
    if(status)return new Response('{"error":"unavailable"}',{status});
    return inner(input,init);
  }) as typeof fetch});
  // Other markets open in the same window are candidates, but the wallet bet only in A.
  const a=await h.market('a'),gone=await h.market('gone'),down=await h.market('down');
  const markets=['a','gone','down'].map(prediction=>({broadcaster:'b1',prediction}));
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  await h.bet(bettor,a.chain.market,1,500_000n,0n);
  failing.set(gone.id,404);failing.set(down.id,503);h.later();
  const account=await h.provider.account(wallet,markets);
  assert.deepEqual(account.positions.map(p=>[p.marketId,p.stake]),[['b1:a','500000']]);
  assert.equal(account.readStatus,'finalized','a market without bets of this wallet does not block betting');

  failing.set(a.id,404);h.clock.now+=30_000;
  const unread=await h.provider.account(wallet,markets);
  assert.deepEqual(unread.positions,[]);
  assert.equal(unread.readStatus,'confirming','the bets of the failing market are not reported as gone');
}));

test('a fresh process that cannot read the market of a bet keeps the account confirming',sqlOptions,()=>withDatabase(async database=>{
  const failing=new Map<string,number>();
  const failingFetch=(inner:typeof fetch)=>(async(input:string|URL|Request,init?:RequestInit)=>{
    const pm=/^\/api\/partner\/markets\/([^/]+)$/.exec(new URL(String(input)).pathname)?.[1];
    const status=pm&&(init?.method??'GET')==='GET'?failing.get(pm):undefined;
    if(status)return new Response('{"error":"unavailable"}',{status});
    return inner(input,init);
  }) as typeof fetch;
  const h=await harness(database,{},{wrapFetch:failingFetch});
  const a=await h.market('a'),b=await h.market('b');
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  await h.bet(bettor,a.chain.market,1,500_000n,0n);
  await h.bet(bettor,b.chain.market,0,300_000n,0n);
  // A restarted process has no cached market accounts, and Byte does not answer for A.
  const fresh=createByteUsdcProvider({database,key:h.fixture.key,runtime:runtime(database,h.fixture.connection),env:{},fetch:failingFetch(h.fixture.fetch),now:()=>h.clock.now});
  failing.set(a.id,503);
  const account=await fresh.account(wallet,['a','b'].map(prediction=>({broadcaster:'b1',prediction})));
  assert.deepEqual(account.positions.map(p=>p.marketId),['b1:b']);
  assert.equal(account.readStatus,'confirming','the bet in A is not reported as gone');
}));

test('readMarkets lists a market of an unregistered provider without chain data',sqlOptions,()=>withDatabase(async database=>{
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id)
    VALUES($1,'b1','ghost','streamer','["0","1"]',now()+interval '1 hour',now()+interval '2 hours','retired-provider')`,[database.namespace]);
  const [market]=await readMarkets(database,new MarketProviders(fixtureProvider()),{kind:'ids',ids:[{broadcaster:'b1',prediction:'ghost'}]});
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
  const [market]=await readMarkets(database,new MarketProviders(fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'}}),[h.provider]),{kind:'ids',ids:[{broadcaster:'b1',prediction:'down'}]});
  assert.equal(market.providerId,'byte-usdc-devnet');
  assert.equal(market.chainStatus,null);
  assert.equal(market.venue,null);
  assert.equal(market.asset?.symbol,'USDC');
}));

test('the provider lifecycle alerts the operator without the key and reports an ambiguous create',sqlOptions,()=>withDatabase(async database=>{
  const facts:{event:string;properties:unknown}[]=[];
  const analytics={enabled:true,fact:(event:string,properties:unknown)=>facts.push({event,properties})} as unknown as Analytics;
  const h=await harness(database,{failNext:{create:'timeout-always'}},{analytics});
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

test('an ambiguous create after Byte answered logs its pm for the operator',sqlOptions,()=>withDatabase(async database=>{
  // Byte created the market, then the RPC check failed: only the operator can link it, with byte-ambiguous.ts associate.
  const h=await harness(database,{},{wrapConnection:inner=>({...inner,getAccountInfo:async()=>{throw new Error('fetch failed');}})});
  const logged:string[]=[],original=console.error;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{
    const close=new Date(h.clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,'b1','unverified','streamer-wallet','["o1","o2"]',$2,$3,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,[database.namespace,close,new Date(close.getTime()+3_600_000)]);
    assert.match(await h.provider.lifecycle.create!({broadcaster:'b1',prediction:'unverified',outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'}),/^ambiguous:/);
  }finally{console.error=original;}
  const pm=h.fixture.state.markets[0].id;
  assert.match(pm,/^pm_/);
  assert.deepEqual(logged.map(line=>JSON.parse(line)),[{event:'byte_create_ambiguous',broadcaster:'b1',prediction:'unverified',pm}]);
  assert.ok(!logged.join('').includes(h.fixture.key));
}));

test('create_failed logs the exact line, never the key nor Byte\'s text',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:409}});
  const logged:string[]=[],original=console.error;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{
    const close=new Date(h.clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,'b1','refused','streamer-wallet','["o1","o2"]',$2,$3,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,[database.namespace,close,new Date(close.getTime()+3_600_000)]);
    await assert.rejects(h.provider.lifecycle.create!({broadcaster:'b1',prediction:'refused',outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'}),
      (error:Error)=>/changed state/.test(error.message));
  }finally{console.error=original;}
  assert.deepEqual(logged,['{"event":"byte_create_failed","broadcaster":"b1","prediction":"refused","reason":"rejected","status":409}']);
  assert.doesNotMatch(logged.join(''),/byte-test-only/);
  assert.doesNotMatch(logged.join(''),/changed state|conflict/);
}));

test('Byte account without a market list reads only the markets open when its bets were placed (200 markets, 2 bets)',sqlOptions,()=>withDatabase(async database=>{
  const reads=new Map<string,number>();let transactions=0;
  const h=await harness(database,{},{
    wrapFetch:inner=>(async(input:string|URL|Request,init?:RequestInit)=>{
      const pm=/^\/api\/partner\/markets\/([^/]+)$/.exec(new URL(String(input)).pathname)?.[1];
      if(pm&&(init?.method??'GET')==='GET')reads.set(pm,(reads.get(pm)??0)+1);
      return inner(input,init);
    }) as typeof fetch,
    wrapConnection:inner=>({...inner,getTransaction:async(...args:Parameters<typeof inner.getTransaction>)=>{transactions++;return inner.getTransaction(...args);}}),
  });
  // 198 markets that closed before this wallet ever bet, and the 2 it bet in.
  for(let i=0;i<198;i++)await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,provider_id,provider_market_id,created_at)
    VALUES($1,'b1',$2,'streamer','["o1","o2"]',now()-interval '1 day',now()-interval '23 hours','byte-usdc-devnet',$3,now()-interval '2 days')`,[database.namespace,`past${i}`,`pm_past${i}`]);
  const a=await h.market('a'),b=await h.market('b');
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  await h.bet(bettor,a.chain.market,0,300_000n,0n);
  await h.bet(bettor,b.chain.market,1,500_000n,1n);
  const all=(await database.query<{broadcaster:string;prediction:string}>('SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1',[database.namespace])).rows;
  assert.equal(all.length,200);
  const statements:{text:string;rows:number}[]=[],query=database.pool.query.bind(database.pool);
  database.pool.query=(async(text:string,values?:unknown[])=>{const result=await query(text,values);statements.push({text,rows:result.rowCount??0});return result;}) as typeof database.pool.query;
  h.later();reads.clear();
  const found=await h.provider.account(wallet);
  assert.equal(statements.filter(s=>s.text.includes('FROM plot_managed_intents')).length,1,'one query for the bets');
  const marketQueries=statements.filter(s=>s.text.includes('provider_market_id,created_at,closes_at'));
  assert.equal(marketQueries.length,1);
  assert.ok(marketQueries[0].rows<=2,`the market query returned ${marketQueries[0].rows} rows`);
  assert.ok([...reads.values()].reduce((sum,n)=>sum+n,0)<=2,'at most one Byte read per market with bets');
  assert.ok([...reads.keys()].every(pm=>pm===a.id||pm===b.id));
  assert.equal(transactions,0,'no getTransaction');
  assert.deepEqual(found.positions.map(p=>[p.marketId,p.stake]).sort(),[['b1:a','300000'],['b1:b','500000']]);
  h.later();
  // Neither query orders its rows: compare the positions by market.
  const byMarket=(account:typeof found)=>({...account,positions:[...account.positions].sort((x,y)=>x.marketId.localeCompare(y.marketId))});
  assert.deepEqual(byMarket(found),byMarket(await h.provider.account(wallet,all)),'the same account as with the full history');
}));

test('Byte account reconciles at most the 3 newest submitted bets and waits at most 1.5 s',sqlOptions,()=>withDatabase(async database=>{
  let gate:Promise<void>|null=null,open=()=>{};
  const h=await harness(database,{},{wrapConnection:inner=>({...inner,getTransaction:async(...args:Parameters<typeof inner.getTransaction>)=>{if(gate)await gate;return inner.getTransaction(...args);}})});
  const m=await h.market('pending');
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58(),ids:string[]=[];
  // Five bets whose transactions finalized; nobody reconciled them. ids[0] is the oldest.
  for(let i=0;i<5;i++){
    const id=await h.bet(bettor,m.chain.market,0,100_000n,BigInt(i),'submitted',true);
    await database.pool.query("UPDATE plot_managed_intents SET created_at=now()-($2*interval '1 minute') WHERE id=$1",[id,5-i]);
    ids.push(id);
  }
  const statuses=async()=>(await database.pool.query<{id:string;status:string}>('SELECT id,status FROM plot_managed_intents WHERE id=ANY($1::uuid[])',[ids])).rows.reduce((all,row)=>({...all,[row.id]:row.status}),{} as Record<string,string>);
  h.later();
  const first=await h.provider.account(wallet);
  assert.equal(first.readStatus,'confirming','the two older bets are still submitted');
  assert.equal(first.positions[0].stake,'500000','submitted bets still count');
  assert.deepEqual(await statuses(),{[ids[0]]:'submitted',[ids[1]]:'submitted',[ids[2]]:'confirmed',[ids[3]]:'confirmed',[ids[4]]:'confirmed'});

  // An RPC that does not answer in time: the read answers without it, and a late answer does not change that response.
  gate=new Promise<void>(resolve=>{open=resolve;});
  h.later();
  const started=Date.now(),slow=await h.provider.account(wallet),elapsed=Date.now()-started;
  assert.ok(elapsed<2_000,`the account read took ${elapsed} ms`);
  assert.equal(slow.readStatus,'confirming');
  const answered=JSON.stringify(slow);
  open();
  for(let i=0;i<50&&Object.values(await statuses()).some(status=>status!=='confirmed');i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(Object.values(await statuses()),['confirmed','confirmed','confirmed','confirmed','confirmed'],'the late reconciliations still confirm the bets');
  assert.equal(JSON.stringify(slow),answered);
}));

test('a reconciliation still running is reused by the next account read and by the worker',sqlOptions,()=>withDatabase(async database=>{
  let open=()=>{},asked=0,signature:string|null=null;
  const gate=new Promise<void>(resolve=>{open=resolve;});
  const h=await harness(database,{},{wrapConnection:inner=>({...inner,getTransaction:async(...args:Parameters<typeof inner.getTransaction>)=>{
    if(args[0]===signature){asked++;await gate;}
    return inner.getTransaction(...args);
  }})});
  const m=await h.market('slow');
  const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
  const id=await h.bet(bettor,m.chain.market,0,100_000n,0n,'submitted',true);
  // In the future so that the worker's first batch holds it even with intents other test files leave in the shared table.
  signature=(await database.pool.query<{signature:string}>("UPDATE plot_managed_intents SET created_at=now()+interval '2 hours' WHERE id=$1 RETURNING signature",[id])).rows[0].signature;
  h.later();
  // The RPC does not answer within either read's wait.
  assert.equal((await h.provider.account(wallet)).readStatus,'confirming');
  h.later();
  assert.equal((await h.provider.account(wallet)).readStatus,'confirming');
  let reached=()=>{},checks=0;
  const batch=new Promise<void>(resolve=>{reached=resolve;});
  const worker=h.provider.reconcileSubmitted!(async()=>{if(checks++===0){reached();return true;}return false;});
  await batch;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(asked,1,'one reconciliation of the intent while it is running');
  open();
  await worker;
  const {rows}=await database.pool.query<{status:string}>('SELECT status FROM plot_managed_intents WHERE id=$1',[id]);
  assert.equal(rows[0].status,'confirmed');
  assert.equal(asked,1);
}));

test('reconcileSubmitted confirms bets nobody reconciled, keeps unfinalized ones and stops when the lease is lost',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('abandoned');
  const bettor=Keypair.generate(),ids:string[]=[];
  // Newest first: three finalized, two that never finalized, then two older finalized ones.
  // In the future so that intents other test files leave in the shared table are older than these.
  const finalized=[true,true,true,false,false,true,true];
  for(const [i,landed] of finalized.entries()){
    const id=landed?await h.bet(bettor,m.chain.market,0,100_000n,BigInt(i),'submitted',true)
      :await h.intent(bettor.publicKey.toBase58(),buildPlaceBetToken({market:m.chain.market,bettor:bettor.publicKey.toBase58(),option:0,amount:100_000n,nonce:BigInt(i),minWeight:0n}),'submitted',`never-finalized-${randomUUID()}`);
    await database.pool.query("UPDATE plot_managed_intents SET created_at=now()+interval '1 hour'-($2*interval '1 minute') WHERE id=$1",[id,i]);
    ids.push(id);
  }
  const statuses=async()=>{const {rows}=await database.pool.query<{id:string;status:string}>('SELECT id,status FROM plot_managed_intents WHERE id=ANY($1::uuid[])',[ids]);return ids.map(id=>rows.find(row=>row.id===id)!.status);};
  // The lease is lost after the first batch of five.
  let checks=0;
  await h.provider.reconcileSubmitted!(async()=>checks++===0);
  assert.equal(checks,2);
  assert.deepEqual(await statuses(),['confirmed','confirmed','confirmed','submitted','submitted','submitted','submitted']);
  await h.provider.reconcileSubmitted!(async()=>true);
  assert.deepEqual(await statuses(),['confirmed','confirmed','confirmed','submitted','submitted','confirmed','confirmed'],'what never finalized is retried next cycle');
}));
