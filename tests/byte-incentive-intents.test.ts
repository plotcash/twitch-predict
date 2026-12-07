import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import bs58 from 'bs58';
import {ComputeBudgetProgram,Keypair,PublicKey,Transaction,TransactionInstruction,type Connection} from '@solana/web3.js';
import type {Accounts} from '../src/cloud/accounts.js';
import type {Analytics} from '../src/cloud/analytics.js';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {initializeManagedIntents,type ManagedInstruction} from '../src/cloud/plot/managed-intents.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {BYTE_ESCROW,buildByteIncentiveTransfer,decodeByteIncentiveTransfer} from '../src/markets/byte/incentive.js';
import {DEVNET_GENESIS,associatedTokenAddress} from '../src/markets/byte/program.js';
import {MarketProviders} from '../src/markets/registry.js';
import {byteFixture,swigExecution,type FixtureQuote} from './fixtures/byte-transport.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const BOUNTY='/providers/byte-usdc-devnet/incentive-intents';
type Intent={id:string;instruction:ManagedInstruction;expiresAt:string;status:string};
type Viewer={keypair:Keypair;wallet:string;token:string};

const toInstruction=(ix:ManagedInstruction)=>new TransactionInstruction({programId:new PublicKey(ix.programId),
  keys:ix.accounts.map(account=>({pubkey:new PublicKey(account.pubkey),isSigner:account.isSigner,isWritable:account.isWritable})),data:Buffer.from(ix.data,'base64')});
const fakeSignature=()=>bs58.encode(randomBytes(64));

async function harness(database:Database,accounts:Accounts,o:{recovery?:(id:string)=>string|null}={}){
  await initializeManagedIntents(database.pool);
  // Only this file writes bounties; earlier tests' rows must not be due for this one's worker.
  await database.pool.query('DELETE FROM plot_byte_incentives');
  const clock={now:Date.now()},facts:{event:string;properties:unknown}[]=[],state={down:false};
  const quote=():FixtureQuote=>({open:true,min:1_000_000n,room:40_000_000n,max:20_000_000n,deadline:clock.now+86_400_000});
  const fixture=byteFixture({quote:quote()});
  const transport=(async(input:string|URL|Request,init?:RequestInit)=>state.down?new Response('down',{status:502}):fixture.fetch(input,init)) as typeof fetch;
  const intentsByInstruction=new Map<string,string>();
  const byte=createByteUsdcProvider({database,key:fixture.key,env:{PLOT_BYTE_INCENTIVES:'1'},fetch:transport,now:()=>clock.now,
    analytics:{fact:(event:string,properties:unknown)=>facts.push({event,properties})} as unknown as Analytics,
    runtime:{connection:fixture.connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
      rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}},
      managedRecovery:async proof=>{const signature=o.recovery?.(intentsByInstruction.get(proof.data)??'');return signature?{signature}:null;}}});
  const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'}});
  const app=cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:'postgres://unused@localhost/test'},new MarketProviders(plot,[byte]));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1`;

  const call=async(method:string,path:string,token:string,body?:unknown,key?:string)=>{
    const response=await fetch(root+path,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as Record<string,unknown>};
  };
  /** A Byte market registered in Plot, created on Byte, with `backed` as its backable outcome. */
  const market=async(prediction:string,backed:string|null='o1')=>{
    const close=new Date(clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,backed_outcome)
      VALUES($1,'b1',$2,'StreamerWa11et11111111111111111111111111','["o1","o2"]',$3,$4,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet',$5)`,
    [database.namespace,prediction,close,new Date(close.getTime()+3_600_000),backed]);
    const pm=await byte.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    const m=fixture.state.markets.find(entry=>entry.id===pm)!;
    m.closeMs=clock.now+86_400_000;
    return {m,identity:twitchMarketHash('b1',prediction)};
  };
  const viewer=async():Promise<Viewer>=>{
    const keypair=Keypair.generate(),wallet=keypair.publicKey.toBase58();
    fixture.state.balances[associatedTokenAddress(wallet)]=50_000_000n;
    return {keypair,wallet,token:(await accounts.walletLogin(wallet)).token};
  };
  const prepare=(who:Viewer,identity:string,parameters:{option?:number;amount?:string}={},o:{key?:string;wallet?:string}={})=>
    call('POST',BOUNTY,who.token,{wallet:o.wallet??who.wallet,operation:'add_incentive',parameters:{marketIdentity:identity,option:0,amount:'5000000',...parameters}},o.key??randomUUID());
  const prepared=async(who:Viewer,identity:string,parameters:{option?:number;amount?:string}={})=>{
    const response=await prepare(who,identity,parameters);
    assert.equal(response.status,200,JSON.stringify(response.body));
    const intent=response.body as unknown as Intent;
    intentsByInstruction.set(intent.instruction.data,intent.id);
    return intent;
  };
  const signed=async(who:Viewer,instructions:TransactionInstruction[],signers:Keypair[]=[who.keypair])=>{
    const tx=new Transaction({feePayer:signers[0].publicKey,...await fixture.connection.getLatestBlockhash()}).add(...instructions);
    tx.sign(...signers);
    return tx;
  };
  /** The wallet signs the prepared transfer top-level, as its own fee payer, and it lands. */
  const land=async(who:Viewer,intent:Intent)=>fixture.connection.sendRawTransaction((await signed(who,[toInstruction(intent.instruction)])).serialize());
  const submit=(who:Viewer,intent:Intent,signature:string)=>call('POST',`${BOUNTY}/${intent.id}/submit`,who.token,{signature});
  const get=async(who:Viewer,intent:Intent)=>(await call('GET',`${BOUNTY}/${intent.id}`,who.token)).body;
  const row=async(intent:Intent)=>(await database.pool.query<{status:string;signature:string|null;attempts:number;last_error:string|null;pm:string;option:number;units:string;wallet:string}>(
    'SELECT status,signature,attempts,last_error,pm,option,units::text,wallet FROM plot_byte_incentives WHERE intent_id=$1',[intent.id])).rows[0];
  const intents=async(wallet:string)=>(await database.pool.query<{n:number}>("SELECT count(*)::int AS n FROM plot_managed_intents WHERE wallet=$1 AND operation='add_incentive'",[wallet])).rows[0].n;
  const worker=()=>byte.incentives!.registerPending(async()=>true);
  const later=(ms:number)=>{clock.now+=ms;};
  const close=()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return {fixture,clock,state,facts,quote,call,market,viewer,prepare,prepared,signed,land,submit,get,row,intents,worker,later,close};
}

test('prepare returns the exact transfer to Byte escrow and stores its registration as prepared',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('exact');
    const who=await h.viewer();
    const intent=await h.prepared(who,identity,{amount:'7500000'});
    assert.equal(intent.status,'prepared');
    assert.deepEqual(decodeByteIncentiveTransfer(intent.instruction),{wallet:who.wallet,units:7_500_000n});
    assert.equal(intent.instruction.accounts[2].pubkey,associatedTokenAddress(BYTE_ESCROW));
    assert.ok(Date.parse(intent.expiresAt)-Date.now()<=121_000,'the intent lives 2 minutes');
    assert.deepEqual(await h.row(intent),{status:'prepared',signature:null,attempts:0,last_error:null,pm:m.id,option:0,units:'7500000',wallet:who.wallet});
    assert.equal((await h.get(who,intent)).registration,'prepared');
  }finally{await h.close();}
}));

test('prepare on a market without backed outcome or on the other option is 422 not_backable and stores nothing',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity:unbacked}=await h.market('unbacked',null),{identity:backed}=await h.market('backed-second','o2');
    const who=await h.viewer();
    for(const [identity,option] of [[unbacked,0],[unbacked,1],[backed,0]] as const){
      const response=await h.prepare(who,identity,{option});
      assert.equal(response.status,422,JSON.stringify(response.body));
      assert.equal(response.body.code,'not_backable');
      assert.equal(response.body.error,'This option does not take bounties.');
    }
    assert.equal(await h.intents(who.wallet),0);
    assert.equal((await database.pool.query('SELECT 1 FROM plot_byte_incentives WHERE wallet=$1',[who.wallet])).rowCount,0);
    await h.prepared(who,backed,{option:1});
  }finally{await h.close();}
}));

test('prepare checks session, wallet, streamer, market, window, limits, escrow and Byte',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('checks');
    const who=await h.viewer();
    const expect=async(response:Promise<{status:number;body:Record<string,unknown>}>,status:number,code?:string,error?:string)=>{
      const {status:got,body}=await response;
      assert.equal(got,status,JSON.stringify(body));
      if(code)assert.equal(body.code,code);
      if(error)assert.equal(body.error,error);
    };
    await expect(h.prepare({...who,token:'not-a-session'},identity),401);
    const other=await h.viewer();
    await expect(h.prepare(who,identity,{},{wallet:other.wallet}),403,undefined,'Wallet mismatch');
    const streamer=await h.viewer();
    await database.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,(SELECT account_id FROM plot_private.account_identities WHERE namespace=$1 AND subject=$2),true)',[database.namespace,streamer.wallet]);
    await expect(h.prepare(streamer,identity),403,undefined,'Streamer accounts cannot add bounties');
    const unlinked=await h.viewer();
    await database.query("DELETE FROM plot_private.account_identities WHERE namespace=$1 AND provider='wallet' AND subject=$2",[database.namespace,unlinked.wallet]);
    await expect(h.prepare(unlinked,identity),403);

    // Market: closed in Plot, closing in Plot or on Byte within 15 s.
    await database.query("UPDATE plot_private.plot_twitch_markets SET phase='locked' WHERE namespace=$1 AND prediction='checks'",[database.namespace]);
    await expect(h.prepare(who,identity),409,'market_closed','This market is closed.');
    await database.query("UPDATE plot_private.plot_twitch_markets SET phase='open',closes_at=now()+interval '10 seconds' WHERE namespace=$1 AND prediction='checks'",[database.namespace]);
    await expect(h.prepare(who,identity),409,'market_closed');
    await database.query("UPDATE plot_private.plot_twitch_markets SET closes_at=now()+interval '10 minutes' WHERE namespace=$1 AND prediction='checks'",[database.namespace]);
    const closeMs=m.closeMs;h.later(4_000);m.closeMs=h.clock.now+10_000;
    await expect(h.prepare(who,identity),409,'market_closed');
    m.closeMs=closeMs;h.later(4_000);

    // Byte's window: closed, or a deadline too close to sign in time.
    h.fixture.state.quote={...h.quote(),open:false};
    await expect(h.prepare(who,identity),409,'incentives_closed','Bounties are closed for this market.');
    h.fixture.state.quote={...h.quote(),deadline:h.clock.now+135_000};
    await expect(h.prepare(who,identity),409,'incentives_closed');
    h.fixture.state.quote=h.quote();

    // Limits: Byte's minimum and maximum, or what room is left without a maximum.
    await expect(h.prepare(who,identity,{amount:'999999'}),422,'below_min','Minimum bounty is 1 USDC.');
    await expect(h.prepare(who,identity,{amount:'20000001'}),422,'above_max','Maximum bounty is 20 USDC.');
    h.fixture.state.quote={...h.quote(),max:null,room:2_500_000n};
    await expect(h.prepare(who,identity,{amount:'2500001'}),422,'above_max','Maximum bounty is 2.5 USDC.');
    h.fixture.state.quote=h.quote();

    // Escrow: another one reported by Byte, none, no USDC account, or a config Plot does not recognize.
    const paused='Bounties are paused. Nothing was charged.';
    h.fixture.state.escrow=Keypair.generate().publicKey.toBase58();h.later(61_000);
    await expect(h.prepare(who,identity),503,'incentives_paused',paused);
    h.fixture.state.escrow=null;h.later(61_000);
    await expect(h.prepare(who,identity),503,'incentives_paused');
    h.fixture.state.escrow=undefined;h.later(61_000);
    const escrowAccount=h.fixture.state.accounts.get(associatedTokenAddress(BYTE_ESCROW))!;
    h.fixture.state.accounts.delete(associatedTokenAddress(BYTE_ESCROW));
    await expect(h.prepare(who,identity),503,'incentives_paused');
    h.fixture.state.accounts.set(associatedTokenAddress(BYTE_ESCROW),escrowAccount);
    h.fixture.state.config={mint:'So11111111111111111111111111111111111111112'};h.later(61_000);
    await expect(h.prepare(who,identity),503,'incentives_paused');
    h.fixture.state.config={};h.later(61_000);

    // Byte does not answer: the quote, or everything.
    h.fixture.state.quote=undefined;
    await expect(h.prepare(who,identity),503,'byte_unavailable','Byte is unavailable. Nothing was charged.');
    h.fixture.state.quote=h.quote();
    h.state.down=true;h.later(61_000);
    await expect(h.prepare(who,identity),503,'byte_unavailable');
    h.state.down=false;h.later(61_000);

    assert.equal(await h.intents(who.wallet),0,'nothing was prepared');
    await h.prepared(who,identity);
    assert.equal(await h.intents(who.wallet),1);
  }finally{await h.close();}
}));

test('same key same body returns the same intent; other body 409',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('idempotent');
    const who=await h.viewer(),key=randomUUID();
    const first=await h.prepare(who,identity,{},{key});
    assert.equal(first.status,200,JSON.stringify(first.body));
    assert.deepEqual((await h.prepare(who,identity,{},{key})).body,first.body);
    const conflict=await h.prepare(who,identity,{amount:'6000000'},{key});
    assert.equal(conflict.status,409);
    assert.equal(conflict.body.code,'idempotency_conflict');
    assert.equal(await h.intents(who.wallet),1);
    assert.equal((await database.pool.query('SELECT 1 FROM plot_byte_incentives WHERE wallet=$1',[who.wallet])).rowCount,1);
  }finally{await h.close();}
}));

test('resubmitting the same signature registers once',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('once');
    const who=await h.viewer();
    const intent=await h.prepared(who,identity);
    const signature=await h.land(who,intent);
    assert.equal(h.fixture.state.balances[associatedTokenAddress(BYTE_ESCROW)],5_000_000n);
    const first=await h.submit(who,intent,signature);
    assert.equal(first.status,200,JSON.stringify(first.body));
    assert.deepEqual(first.body,{signature,status:'confirmed',registration:'registered'});
    const again=await h.submit(who,intent,signature);
    assert.deepEqual(again.body,{signature,status:'confirmed',registration:'registered'});
    await h.worker();
    assert.equal(h.fixture.state.incentiveCalls,1);
    assert.deepEqual(h.fixture.state.incentiveRequests,[{pm:m.id,option:0,tx:signature,idempotencyKey:intent.id}]);
    assert.equal((await h.get(who,intent)).registration,'registered');
  }finally{await h.close();}
}));

test('a signature used by another intent is rejected',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('reused');
    const who=await h.viewer();
    const first=await h.prepared(who,identity),second=await h.prepared(who,identity);
    const signature=await h.land(who,first);
    assert.equal((await h.submit(who,first,signature)).status,200);
    assert.equal((await h.submit(who,second,signature)).status,409);
    assert.equal((await h.row(second)).status,'prepared');
    assert.equal(h.fixture.state.incentiveCalls,1);
  }finally{await h.close();}
}));

test('submit with a transaction that differs registers nothing in Byte',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('differs');
    const who=await h.viewer();
    const intent=await h.prepared(who,identity,{amount:'5000000'});
    const other=await h.prepared(who,identity,{amount:'5000001'});
    const clone=(tx:Parameters<typeof h.fixture.state.transactions.set>[1])=>{const signature=fakeSignature();h.fixture.state.transactions.set(signature,tx);return signature;};
    // Another amount, a transfer signed by another wallet, a late one: none is this bounty.
    assert.equal((await h.submit(who,intent,await h.land(who,other))).status,409);
    const stranger=await h.viewer();
    assert.equal((await h.submit(who,intent,clone(swigExecution(buildByteIncentiveTransfer({wallet:stranger.wallet,units:5_000_000n}),stranger.wallet)))).status,409);
    const landed=h.fixture.state.transactions.get(await h.land(who,intent))!;
    assert.equal((await h.submit(who,intent,clone({...landed,blockTime:landed.blockTime!+600}))).status,409);
    assert.equal((await h.submit(who,intent,fakeSignature())).status,409,'not on-chain');
    assert.equal(h.fixture.state.incentiveCalls,0);
    assert.equal((await h.row(intent)).status,'prepared');
    // Crossmint runs the exact transfer by CPI: accepted.
    const execution=swigExecution(toInstruction(intent.instruction),who.wallet);
    const accepted=await h.submit(who,intent,clone(execution));
    assert.equal(accepted.status,200,JSON.stringify(accepted.body));
    assert.equal(accepted.body.registration,'registered');
  }finally{await h.close();}
}));

test('Phantom broadcast sends only the exact prepared bounty',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('broadcast');
    const who=await h.viewer();
    const intent=await h.prepared(who,identity);
    const ix=toInstruction(intent.instruction);
    const broadcast=async(target:Intent,tx:Transaction)=>h.call('POST',`${BOUNTY}/${target.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')});
    assert.equal((await broadcast(intent,await h.signed(who,[ix],[Keypair.generate(),who.keypair]))).status,422,'another fee payer');
    assert.equal((await broadcast(intent,await h.signed(who,[ComputeBudgetProgram.setComputeUnitLimit({units:200_000}),ix]))).status,422,'extra instruction');
    const altered=await broadcast(intent,await h.signed(who,[buildByteIncentiveTransfer({wallet:who.wallet,units:5_000_001n})]));
    assert.equal(altered.status,422,'altered amount');
    assert.equal(altered.body.error,'The signed transaction does not match the prepared bounty.');
    assert.equal(h.fixture.state.transactions.size,0);

    const expired=await h.prepared(who,identity,{amount:'3000000'});
    await database.pool.query("UPDATE plot_managed_intents SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);
    const late=await broadcast(expired,await h.signed(who,[toInstruction(expired.instruction)]));
    assert.equal(late.status,409);
    assert.equal(late.body.error,'This bounty expired. Nothing was charged.');
    assert.equal(h.fixture.state.transactions.size,0);

    const relayed=await broadcast(intent,await h.signed(who,[ix]));
    assert.equal(relayed.status,200,JSON.stringify(relayed.body));
    const signature=relayed.body.signature as string;
    assert.ok(h.fixture.state.transactions.has(signature));
    assert.equal((await h.get(who,intent)).status,'prepared','broadcasting does not mark the intent');
    assert.deepEqual((await h.submit(who,intent,signature)).body,{signature,status:'confirmed',registration:'registered'});
  }finally{await h.close();}
}));

test('registration: 2xx registered; timeout and 5xx pending then the worker retries with the same signature and key; 4xx rejected with an alert without key or body; 10 attempts rejected',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  const logged:string[]=[],error=console.error;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{
    const {m,identity}=await h.market('registration');
    const who=await h.viewer();
    let units=1_000_000;
    const added=async(reply:'ok'|'timeout'|'500'|'400')=>{
      h.fixture.state.incentiveReply=reply;
      // Another amount each time: the same transfer signed with the same blockhash would be the same signature.
      const intent=await h.prepared(who,identity,{amount:String(units++)});
      const signature=await h.land(who,intent);
      const response=await h.submit(who,intent,signature);
      assert.equal(response.status,200,JSON.stringify(response.body));
      return {intent,signature,registration:response.body.registration};
    };

    const ok=await added('ok');
    assert.equal(ok.registration,'registered');

    // Ambiguous answers stay pending and are retried later, always with the same signature and key.
    const calls=h.fixture.state.incentiveCalls!;
    const pending=await added('timeout');
    assert.equal(pending.registration,'pending');
    assert.equal((await h.get(who,pending.intent)).registration,'pending');
    assert.equal((await h.row(pending.intent)).last_error,'timeout');
    await h.worker();
    assert.equal(h.fixture.state.incentiveCalls,calls+1,'not due yet');
    h.fixture.state.incentiveReply='500';h.later(31_000);
    await h.worker();
    assert.deepEqual(await h.row(pending.intent).then(row=>[row.status,row.attempts,row.last_error]),['pending',2,'http_5xx']);
    h.later(31_000);await h.worker();
    assert.equal(h.fixture.state.incentiveCalls,calls+2,'the second retry waits 60 s');
    h.fixture.state.incentiveReply='ok';h.later(30_000);
    await h.worker();
    assert.equal((await h.row(pending.intent)).status,'registered');
    const retries=h.fixture.state.incentiveRequests!.slice(calls);
    assert.equal(retries.length,3);
    assert.ok(retries.every(entry=>entry.pm===m.id&&entry.tx===pending.signature&&entry.idempotencyKey===pending.intent.id));
    assert.equal(logged.length,0);

    // Byte rejects: the bounty is rejected and the operator alerted, without the key or Byte's body.
    const rejected=await added('400');
    assert.equal(rejected.registration,'rejected');
    assert.equal((await h.get(who,rejected.intent)).registration,'rejected');
    assert.equal((await h.row(rejected.intent)).last_error,'http_4xx');
    assert.equal(logged.length,1);
    assert.deepEqual(JSON.parse(logged[0]),{event:'byte_incentive_rejected',broadcaster:'b1',prediction:'registration',pm:m.id,intent:rejected.intent.id,reason:'http_4xx'});
    assert.ok(!logged[0].includes(h.fixture.key)&&!logged[0].includes('invalid incentive'));
    assert.deepEqual(h.facts,[{event:'incentive_rejected',properties:{market_id:'b1:registration'}}]);

    // Ten ambiguous attempts: rejected and alerted.
    const exhausted=await added('500');
    for(let attempt=2;attempt<=10;attempt++){h.later(3_601_000);await h.worker();}
    assert.deepEqual(await h.row(exhausted.intent).then(row=>[row.status,row.attempts,row.last_error]),['rejected',10,'attempts_exhausted']);
    h.later(3_601_000);await h.worker();
    assert.equal(h.fixture.state.incentiveRequests!.filter(entry=>entry.tx===exhausted.signature).length,10);
    assert.equal(logged.length,2);
    assert.equal(JSON.parse(logged[1]).reason,'attempts_exhausted');
  }finally{console.error=error;await h.close();}
}));

test('a transfer submitted through recovery is registered by the worker',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const recovered=new Map<string,string>();
  const h=await harness(database,accounts,{recovery:id=>recovered.get(id)??null});
  try{
    const {identity}=await h.market('recovered');
    const who=await h.viewer();
    // Crossmint executed it but the client never submitted: reconcile recovers the signature and registers it.
    const viaReconcile=await h.prepared(who,identity);
    recovered.set(viaReconcile.id,await h.land(who,viaReconcile));
    const reconciled=await h.call('POST',`${BOUNTY}/${viaReconcile.id}/reconcile`,who.token);
    assert.equal(reconciled.status,200,JSON.stringify(reconciled.body));
    assert.equal(reconciled.body.registration,'registered');
    // Verified on-chain by another path (the process stopped before registering): the worker picks it up.
    const verified=await h.prepared(who,identity,{amount:'6000000'});
    const signature=await h.land(who,verified);
    await database.pool.query("UPDATE plot_managed_intents SET status='confirmed',signature=$2 WHERE id=$1",[verified.id,signature]);
    assert.equal((await h.row(verified)).status,'prepared');
    await h.worker();
    assert.deepEqual(await h.row(verified).then(row=>[row.status,row.signature]),['registered',signature]);
    assert.equal(h.fixture.state.incentiveCalls,2);
  }finally{await h.close();}
}));

/** Transfers that landed but the RPC does not return yet, as before they confirm. */
function unconfirmed(connection:{getTransaction:Connection['getTransaction']}){
  const hidden=new Set<string>(),getTransaction=connection.getTransaction.bind(connection);
  connection.getTransaction=(async(signature:string,config?:unknown)=>hidden.has(signature)?null:getTransaction(signature,config as never)) as Connection['getTransaction'];
  return hidden;
}
const candidate=async(database:Database,intent:Intent)=>(await database.pool.query<{candidate_signature:string|null}>('SELECT candidate_signature FROM plot_byte_incentives WHERE intent_id=$1',[intent.id])).rows[0].candidate_signature;

test('a signed bounty that confirms late is verified and registered: Phantom broadcast without submit, a submit before it confirmed, and a reconcile',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('late');
    const who=await h.viewer();
    const hidden=unconfirmed(h.fixture.connection as unknown as {getTransaction:Connection['getTransaction']});
    /** Phantom signs; the server broadcasts it; the transfer has not confirmed yet. */
    const broadcast=async(intent:Intent)=>{
      const tx=await h.signed(who,[toInstruction(intent.instruction)]),signature=bs58.encode(tx.signature!);
      hidden.add(signature);
      const response=await h.call('POST',`${BOUNTY}/${intent.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')});
      assert.equal(response.status,200,JSON.stringify(response.body));
      return signature;
    };

    // The client's answer was lost: it never submits. The worker verifies the signature the server broadcast.
    const lost=await h.prepared(who,identity);
    const lostSignature=await broadcast(lost);
    await h.worker();
    assert.equal(h.fixture.state.incentiveCalls,0,'not confirmed yet: nothing registered');
    assert.equal((await h.get(who,lost)).status,'prepared');
    hidden.delete(lostSignature);
    await h.worker();
    assert.deepEqual(await h.row(lost).then(row=>[row.status,row.signature]),['registered',lostSignature]);
    assert.equal((await h.get(who,lost)).status,'confirmed');

    // The client submitted before the transfer confirmed: refused, but kept for the worker.
    const early=await h.prepared(who,identity,{amount:'6000000'});
    const earlySignature=await broadcast(early);
    assert.equal((await h.submit(who,early,earlySignature)).status,409);
    assert.equal((await h.row(early)).status,'prepared');
    hidden.delete(earlySignature);
    await h.worker();
    assert.deepEqual(await h.row(early).then(row=>[row.status,row.signature]),['registered',earlySignature]);

    // A managed wallet's signature submitted before it confirmed, then reconciled by the client.
    const managed=await h.prepared(who,identity,{amount:'7000000'});
    const managedTx=await h.signed(who,[toInstruction(managed.instruction)]),managedSignature=bs58.encode(managedTx.signature!);
    hidden.add(managedSignature);
    await h.fixture.connection.sendRawTransaction(managedTx.serialize());
    assert.equal((await h.submit(who,managed,managedSignature)).status,409);
    hidden.delete(managedSignature);
    const reconciled=await h.call('POST',`${BOUNTY}/${managed.id}/reconcile`,who.token);
    assert.equal(reconciled.status,200,JSON.stringify(reconciled.body));
    assert.equal(reconciled.body.registration,'registered');

    assert.deepEqual(h.fixture.state.incentiveRequests,[
      {pm:m.id,option:0,tx:lostSignature,idempotencyKey:lost.id},{pm:m.id,option:0,tx:earlySignature,idempotencyKey:early.id},{pm:m.id,option:0,tx:managedSignature,idempotencyKey:managed.id}]);
    await h.worker();
    assert.equal(h.fixture.state.incentiveCalls,3,'each registered once');
  }finally{await h.close();}
}));

test('a kept signature that is not the bounty is never accepted; one that failed on-chain or never landed fails the bounty',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('kept');
    const who=await h.viewer();
    const hidden=unconfirmed(h.fixture.connection as unknown as {getTransaction:Connection['getTransaction']});
    const sendHidden=async(intent:Intent)=>{
      const tx=await h.signed(who,[toInstruction(intent.instruction)]),signature=bs58.encode(tx.signature!);
      hidden.add(signature);
      await h.fixture.connection.sendRawTransaction(tx.serialize());
      return signature;
    };

    // Another bounty's transfer, submitted for this one before it confirmed: once visible it does not match.
    const intent=await h.prepared(who,identity),other=await h.prepared(who,identity,{amount:'6000000'});
    const otherSignature=await sendHidden(other);
    assert.equal((await h.submit(who,intent,otherSignature)).status,409);
    hidden.delete(otherSignature);
    await h.worker();
    assert.equal((await h.get(who,intent)).status,'prepared');
    assert.deepEqual(await h.row(intent).then(row=>[row.status,row.signature]),['prepared',null]);
    assert.equal(await candidate(database,intent),null,'dropped once it proved to be another transfer');

    // Landed with an error: nothing was charged and it can never land again.
    const failing=await h.prepared(who,identity,{amount:'7000000'});
    const failingSignature=await sendHidden(failing);
    assert.equal((await h.submit(who,failing,failingSignature)).status,409);
    const landed=h.fixture.state.transactions.get(failingSignature)!;
    h.fixture.state.transactions.set(failingSignature,{...landed,meta:{...landed.meta!,err:{InstructionError:[0,'Custom']}}});
    hidden.delete(failingSignature);
    await h.worker();
    assert.equal((await h.get(who,failing)).status,'failed');
    assert.equal((await h.row(failing)).status,'prepared');

    // Never reached the network: once its blockhash can no longer land, it failed.
    const lost=await h.prepared(who,identity,{amount:'8000000'});
    assert.equal((await h.submit(who,lost,fakeSignature())).status,409);
    await h.worker();
    assert.equal((await h.get(who,lost)).status,'prepared','still within its window');
    await database.pool.query("UPDATE plot_managed_intents SET expires_at=now()-interval '4 minutes' WHERE id=$1",[lost.id]);
    await h.worker();
    assert.equal((await h.get(who,lost)).status,'failed');

    assert.equal(h.fixture.state.incentiveCalls,0,'nothing registered with Byte');
  }finally{await h.close();}
}));

test('a kept signature is never replaced: another broadcast is 409 and never sent, an early submit does not take its place',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('one-candidate');
    const who=await h.viewer();
    const hidden=unconfirmed(h.fixture.connection as unknown as {getTransaction:Connection['getTransaction']});
    const intent=await h.prepared(who,identity),ix=toInstruction(intent.instruction);
    const broadcast=(tx:Transaction)=>h.call('POST',`${BOUNTY}/${intent.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')});
    const first=await h.signed(who,[ix]),firstSignature=bs58.encode(first.signature!);
    hidden.add(firstSignature);
    assert.equal((await broadcast(first)).status,200);
    assert.equal((await broadcast(first)).status,200,'the same bytes again are fine');
    // The same transfer signed again with another blockhash: another signature for the same bounty.
    const second=new Transaction({feePayer:who.keypair.publicKey,blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:1}).add(ix);
    second.sign(who.keypair);
    const again=await broadcast(second);
    assert.equal(again.status,409,JSON.stringify(again.body));
    assert.ok(!h.fixture.state.transactions.has(bs58.encode(second.signature!)),'never sent');
    assert.equal(await candidate(database,intent),firstSignature);
    // A signature submitted before it confirms is refused and does not replace the kept one either.
    assert.equal((await h.submit(who,intent,fakeSignature())).status,409);
    assert.equal(await candidate(database,intent),firstSignature);
    hidden.delete(firstSignature);
    await h.worker();
    assert.deepEqual(await h.row(intent).then(row=>[row.status,row.signature]),['registered',firstSignature]);
    assert.deepEqual(h.fixture.state.incentiveRequests,[{pm:m.id,option:0,tx:firstSignature,idempotencyKey:intent.id}]);
  }finally{await h.close();}
}));

test('a stale kept signature that landed without an error but the RPC does not return yet stays prepared and registers later',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('lagging');
    const who=await h.viewer();
    const hidden=unconfirmed(h.fixture.connection as unknown as {getTransaction:Connection['getTransaction']});
    const intent=await h.prepared(who,identity);
    const tx=await h.signed(who,[toInstruction(intent.instruction)]),signature=bs58.encode(tx.signature!);
    hidden.add(signature);
    assert.equal((await h.call('POST',`${BOUNTY}/${intent.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')})).status,200);
    // It landed inside the intent's window, which has passed since.
    await database.pool.query("UPDATE plot_managed_intents SET created_at=now()-interval '6 minutes',expires_at=now()-interval '4 minutes' WHERE id=$1",[intent.id]);
    const landed=h.fixture.state.transactions.get(signature)!;
    h.fixture.state.transactions.set(signature,{...landed,blockTime:Math.floor(Date.now()/1000)-300});
    await h.worker();
    assert.equal((await h.row(intent)).status,'prepared','a transfer that may have moved USDC is never final while unverified');
    hidden.delete(signature);
    await h.worker();
    assert.equal(h.fixture.state.incentiveCalls,1);
  }finally{await h.close();}
}));

test('a kept signature the network saw but that never verifies is rejected with an alert once its window passed, and leaves the worker',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  const logged:string[]=[],error=console.error;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{
    const {m,identity}=await h.market('unverifiable');
    const who=await h.viewer();
    const hidden=unconfirmed(h.fixture.connection as unknown as {getTransaction:Connection['getTransaction']});
    const intent=await h.prepared(who,identity);
    const tx=await h.signed(who,[toInstruction(intent.instruction)]),signature=bs58.encode(tx.signature!);
    hidden.add(signature);
    assert.equal((await h.call('POST',`${BOUNTY}/${intent.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')})).status,200);
    // It landed with an error and outside the intent's window: neither this bounty failing nor a transfer that verifies.
    const landed=h.fixture.state.transactions.get(signature)!;
    h.fixture.state.transactions.set(signature,{...landed,blockTime:landed.blockTime!+600,meta:{...landed.meta!,err:{InstructionError:[0,'Custom']}}});
    hidden.delete(signature);
    await h.worker();
    assert.equal((await h.row(intent)).status,'prepared','its blockhash may still land something');
    assert.equal(logged.length,0);
    await database.pool.query("UPDATE plot_managed_intents SET expires_at=now()-interval '4 minutes' WHERE id=$1",[intent.id]);
    await h.worker();
    assert.deepEqual(await h.row(intent).then(row=>[row.status,row.last_error]),['rejected','unverifiable']);
    assert.equal((await h.get(who,intent)).registration,'rejected');
    assert.equal(logged.length,1);
    assert.deepEqual(JSON.parse(logged[0]),{event:'byte_incentive_rejected',broadcaster:'b1',prediction:'unverifiable',pm:m.id,intent:intent.id,reason:'unverifiable'});
    assert.ok(!logged[0].includes(h.fixture.key));
    assert.deepEqual(h.facts,[{event:'incentive_rejected',properties:{market_id:'b1:unverifiable'}}]);
    // Final: a reconcile, a submit or another turn of the worker leave it as is, without another alert.
    const reconciled=await h.call('POST',`${BOUNTY}/${intent.id}/reconcile`,who.token);
    assert.equal(reconciled.status,200,JSON.stringify(reconciled.body));
    assert.equal(reconciled.body.registration,'rejected');
    assert.equal((await h.submit(who,intent,signature)).status,409);
    await h.worker();
    assert.equal((await h.row(intent)).status,'rejected');
    assert.equal(logged.length,1);
    assert.equal(h.fixture.state.incentiveCalls,0,'nothing registered with Byte');
  }finally{console.error=error;await h.close();}
}));

test('quote is open:false on a closed market or window and 503 when Byte is down',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m}=await h.market('quoted'),{m:unbacked}=await h.market('quoted-unbacked',null);
    const who=await h.viewer();
    const quote=(prediction:string,option:string,token=who.token)=>h.call('GET',`/markets/b1/${prediction}/incentive-quote?option=${option}`,token);
    const open=await quote('quoted','o1');
    assert.equal(open.status,200,JSON.stringify(open.body));
    assert.deepEqual(open.body,{outcomeId:'o1',open:true,minUnits:'1000000',maxUnits:'20000000',deadline:new Date(h.quote().deadline).toISOString()});
    h.fixture.state.quote={...h.quote(),max:null};
    assert.equal((await quote('quoted','o1')).body.maxUnits,'40000000','without a maximum, the room left');
    const shut=(body:Record<string,unknown>,outcomeId:string)=>{assert.equal(body.open,false,JSON.stringify(body));assert.equal(body.outcomeId,outcomeId);assert.equal(body.minUnits,'0');assert.equal(body.maxUnits,'0');};
    shut((await quote('quoted','o2')).body,'o2');
    shut((await quote('quoted-unbacked','o1')).body,'o1');
    h.fixture.state.quote={...h.quote(),open:false};
    assert.equal((await quote('quoted','o1')).body.open,false);
    h.fixture.state.quote={...h.quote(),deadline:h.clock.now+135_000};
    assert.equal((await quote('quoted','o1')).body.open,false);
    h.fixture.state.quote=h.quote();
    const closeMs=m.closeMs;h.later(4_000);m.closeMs=h.clock.now+10_000;
    shut((await quote('quoted','o1')).body,'o1');
    m.closeMs=closeMs;h.later(4_000);
    await database.query("UPDATE plot_private.plot_twitch_markets SET phase='locked' WHERE namespace=$1 AND prediction='quoted'",[database.namespace]);
    shut((await quote('quoted','o1')).body,'o1');
    await database.query("UPDATE plot_private.plot_twitch_markets SET phase='open' WHERE namespace=$1 AND prediction='quoted'",[database.namespace]);

    h.fixture.state.quote=undefined;
    const down=await quote('quoted','o1');
    assert.equal(down.status,503);
    assert.equal(down.body.code,'byte_unavailable');
    h.fixture.state.quote=h.quote();h.state.down=true;h.later(4_000);
    assert.equal((await quote('quoted','o1')).status,503);
    h.state.down=false;
    assert.equal((await quote('quoted','o1','not-a-session')).status,401);
    assert.equal(unbacked.status,'open');
  }finally{await h.close();}
}));
