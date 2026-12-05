import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import bs58 from 'bs58';
import {ComputeBudgetProgram,Keypair,PublicKey,SendTransactionError,SystemInstruction,SystemProgram,Transaction,TransactionInstruction,type Connection,type VersionedTransactionResponse} from '@solana/web3.js';
import type {Accounts} from '../src/cloud/accounts.js';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {initializeManagedIntents,type ManagedInstruction} from '../src/cloud/plot/managed-intents.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {BYTE_PROGRAM,DEVNET_GENESIS,associatedTokenAddress,buildPlaceBetToken,decodePlaceBetToken} from '../src/markets/byte/program.js';
import {MarketProviders} from '../src/markets/registry.js';
import {byteFixture,swigExecution} from './fixtures/byte-transport.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const BYTE='/providers/byte-usdc-devnet/managed-intents';
type Intent={id:string;instruction:ManagedInstruction;expiresAt:string;status:string};
type Bettor={keypair:Keypair;wallet:string;token:string};

const toInstruction=(ix:ManagedInstruction)=>new TransactionInstruction({programId:new PublicKey(ix.programId),
  keys:ix.accounts.map(account=>({pubkey:new PublicKey(account.pubkey),isSigner:account.isSigner,isWritable:account.isWritable})),data:Buffer.from(ix.data,'base64')});
const fakeSignature=()=>bs58.encode(randomBytes(64));

async function harness(database:Database,accounts:Accounts){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(),clock={now:Date.now()},transfers=new Set<string>(),plotCalls:string[]=[];
  const state={brokenConfig:false as false|'unreadable'|'down',rpcDown:false};
  const transport=(async(input:string|URL|Request,init?:RequestInit)=>{
    if(state.brokenConfig&&String(input).endsWith('/api/bets/open'))
      return state.brokenConfig==='down'?new Response('down',{status:502}):new Response('<html>maintenance</html>',{status:200});
    return fixture.fetch(input,init);
  }) as typeof fetch;
  // The fixture only lands Byte and ATA instructions; the sponsor's SOL top-ups are recorded and credited here.
  const connection={
    ...fixture.connection,
    getBlockHeight:async()=>0,
    async sendRawTransaction(raw:Buffer|Uint8Array|number[],options?:unknown){
      const tx=Transaction.from(Buffer.from(raw as Uint8Array));
      // The RPC answers a failed preflight with SendTransactionError; an unreachable RPC proves nothing.
      if(state.rpcDown)throw new TypeError('fetch failed');
      if(!tx.instructions.length||!tx.instructions.every(ix=>ix.programId.equals(SystemProgram.programId)))return fixture.connection.sendRawTransaction(raw,options)
        .catch((error:Error)=>{throw new SendTransactionError({action:'simulate',signature:'',transactionMessage:error.message,logs:[]});});
      assert.ok(tx.verifySignatures());
      for(const ix of tx.instructions){
        const {toPubkey,lamports}=SystemInstruction.decodeTransfer(ix),to=toPubkey.toBase58();
        fixture.state.balances[to]=(fixture.state.balances[to]??0n)+BigInt(lamports);
      }
      const signature=bs58.encode(tx.signature!);
      transfers.add(signature);
      return signature;
    },
    async getSignatureStatuses(signatures:string[],config?:unknown){
      if(signatures.every(signature=>transfers.has(signature)))return {context:{slot:1},value:signatures.map(()=>({slot:1,confirmations:null,err:null,confirmationStatus:'confirmed' as const}))};
      return fixture.connection.getSignatureStatuses(signatures,config);
    },
    async confirmTransaction(strategy:string|{signature:string},commitment?:unknown){
      const signature=typeof strategy==='string'?strategy:strategy.signature;
      if(transfers.has(signature))return {context:{slot:1},value:{err:null}};
      return fixture.connection.confirmTransaction(strategy,commitment);
    },
  };
  const byte=createByteUsdcProvider({database,key:fixture.key,env:{},fetch:transport,now:()=>clock.now,runtime:{
    connection:connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:10_000_000n,maxPerUser:10n**12n,maxGlobal:10n**15n,maxAccountsPerUser:1_000,maxAccountsGlobal:1_000_000}},
  }});
  const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'},invoke:async action=>{plotCalls.push(action);return {id:'plot-intent',status:'prepared'};}});
  const app=cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:'postgres://unused@localhost/test'},new MarketProviders(plot,[byte]));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1`;

  const call=async(method:string,path:string,token:string,body?:unknown,key?:string)=>{
    const response=await fetch(root+path,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as Record<string,unknown>};
  };
  /** A Byte market registered in Plot and created on Byte through the provider lifecycle. */
  const market=async(prediction:string)=>{
    const close=new Date(clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,
    [database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
    const pm=await byte.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    const m=fixture.state.markets.find(entry=>entry.id===pm)!;
    m.closeMs=clock.now+86_400_000;
    return {m,identity:twitchMarketHash('b1',prediction)};
  };
  const bettor=async():Promise<Bettor>=>{
    const keypair=Keypair.generate(),wallet=keypair.publicKey.toBase58();
    fixture.state.balances[associatedTokenAddress(wallet)]=50_000_000n;
    return {keypair,wallet,token:(await accounts.walletLogin(wallet)).token};
  };
  const prepare=(who:Bettor,identity:string,parameters:{option?:number;amount?:string;sequence?:string}={},o:{key?:string;wallet?:string}={})=>
    call('POST',BYTE,who.token,{wallet:o.wallet??who.wallet,operation:'place_prediction',parameters:{marketIdentity:identity,option:0,amount:'1000000',sequence:'0',...parameters}},o.key??randomUUID());
  const prepared=async(who:Bettor,identity:string,parameters:{option?:number;amount?:string;sequence?:string}={})=>{
    const response=await prepare(who,identity,parameters);
    assert.equal(response.status,200,JSON.stringify(response.body));
    return response.body as unknown as Intent;
  };
  /** The wallet signs the prepared instruction top-level, as its own fee payer. */
  const signed=async(who:Bettor,instructions:TransactionInstruction[],signers:Keypair[]=[who.keypair])=>{
    const tx=new Transaction({feePayer:signers[0].publicKey,...await fixture.connection.getLatestBlockhash()}).add(...instructions);
    tx.sign(...signers);
    return tx;
  };
  const land=async(who:Bettor,intent:Intent)=>fixture.connection.sendRawTransaction((await signed(who,[toInstruction(intent.instruction)])).serialize());
  const submit=(who:Bettor,intent:Intent,signature:string)=>call('POST',`${BYTE}/${intent.id}/submit`,who.token,{signature});
  const status=async(who:Bettor,intent:Intent)=>(await call('GET',`${BYTE}/${intent.id}`,who.token)).body.status;
  const grants=async(wallet:string)=>(await database.pool.query<{n:number}>('SELECT count(*)::int AS n FROM plot_managed_rent_grants WHERE wallet=$1',[wallet])).rows[0].n;
  const close=()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return {fixture,clock,state,plotCalls,call,market,bettor,prepare,prepared,signed,land,submit,status,grants,close};
}

test('prepare returns the exact PlaceBetToken for the Byte market with nonce = sequence',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('exact');
    const who=await h.bettor();
    const intent=await h.prepared(who,identity,{option:1,amount:'2500000',sequence:'0'});
    assert.equal(intent.status,'prepared');
    const bet=decodePlaceBetToken(intent.instruction);
    assert.deepEqual(bet,{market:m.chain.market,bettor:who.wallet,option:1,amount:2_500_000n,nonce:0n,minWeight:0n});
    assert.equal(intent.instruction.programId,BYTE_PROGRAM);
  }finally{await h.close();}
}));

test('prepare rejects amounts, closed markets, paused config, conflicts and foreign actors',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('rejects');
    const who=await h.bettor();
    const expect=async(response:Promise<{status:number;body:Record<string,unknown>}>,status:number,code?:string,error?:string)=>{
      const {status:got,body}=await response;
      assert.equal(got,status,JSON.stringify(body));
      if(code)assert.equal(body.code,code);
      if(error)assert.equal(body.error,error);
    };
    await expect(h.prepare(who,identity,{amount:'99999'}),422,'below_min');
    await expect(h.prepare(who,identity,{amount:'25000001'}),422,'above_max');
    await expect(h.prepare(who,identity,{option:2}),422);
    Object.assign(m,{pools:[499_500_000n,0n],total:499_500_000n});h.clock.now+=4_000;
    await expect(h.prepare(who,identity,{amount:'1000000'}),422,'pool_full');
    Object.assign(m,{pools:[0n,0n],total:0n});h.clock.now+=4_000;

    h.fixture.state.config={mint:'So11111111111111111111111111111111111111112'};h.clock.now+=61_000;
    await expect(h.prepare(who,identity),503,undefined,'Byte bets are paused.');
    h.fixture.state.config={};h.state.brokenConfig='unreadable';h.clock.now+=61_000;
    await expect(h.prepare(who,identity),503,undefined,'Byte bets are paused.');
    h.state.brokenConfig='down';h.clock.now+=61_000;
    await expect(h.prepare(who,identity),503,undefined,'Byte is not available right now. Nothing was charged.');
    h.state.brokenConfig=false;h.clock.now+=61_000;

    await database.query("UPDATE plot_private.plot_twitch_markets SET phase='locked' WHERE namespace=$1 AND prediction='rejects'",[database.namespace]);
    await expect(h.prepare(who,identity),409,'market_closed','This market is closed.');
    await database.query("UPDATE plot_private.plot_twitch_markets SET phase='open',closes_at=now()+interval '10 seconds' WHERE namespace=$1 AND prediction='rejects'",[database.namespace]);
    await expect(h.prepare(who,identity),409,'market_closed');
    await database.query("UPDATE plot_private.plot_twitch_markets SET closes_at=now()+interval '10 minutes' WHERE namespace=$1 AND prediction='rejects'",[database.namespace]);
    const closeMs=m.closeMs;m.closeMs=h.clock.now+4_000+10_000;h.clock.now+=4_000;
    await expect(h.prepare(who,identity),409,'market_closed');
    m.closeMs=closeMs;h.clock.now+=4_000;

    // A verified bet on option 0: the next one must be on option 0 with nonce 1.
    const first=await h.prepared(who,identity,{option:0,sequence:'0'});
    assert.equal((await h.submit(who,first,await h.land(who,first))).status,200);
    await expect(h.prepare(who,identity,{option:1,sequence:'1'}),409,'option_conflict');
    await expect(h.prepare(who,identity,{option:0,sequence:'0'}),409,'stale_sequence');
    await expect(h.prepare(who,identity,{option:0,sequence:'2'}),409,'stale_sequence');
    // A bet that landed but was never submitted still takes its nonce.
    const second=await h.prepared(who,identity,{option:0,sequence:'1'});
    await h.land(who,second);
    await expect(h.prepare(who,identity,{option:0,sequence:'1'}),409,'stale_sequence');

    const streamer=await h.bettor();
    await database.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,(SELECT account_id FROM plot_private.account_identities WHERE namespace=$1 AND subject=$2),true)',[database.namespace,streamer.wallet]);
    await expect(h.prepare(streamer,identity),403);
    const other=await h.bettor();
    await expect(h.prepare(who,identity,{},{wallet:other.wallet}),403);
  }finally{await h.close();}
}));

test('each Byte bet gets its own rent top-up, one per nonce',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('rent');
    const who=await h.bettor(),key=randomUUID();
    const first=await h.prepare(who,identity,{sequence:'0'},{key});
    assert.equal(first.status,200);
    assert.equal(await h.grants(who.wallet),1);
    // The same request again is idempotent and pays nothing more.
    assert.deepEqual((await h.prepare(who,identity,{sequence:'0'},{key})).body,first.body);
    assert.equal(await h.grants(who.wallet),1);
    const intent=first.body as unknown as Intent;
    assert.equal((await h.submit(who,intent,await h.land(who,intent))).status,200);
    await h.prepared(who,identity,{sequence:'1'});
    assert.equal(await h.grants(who.wallet),2);
  }finally{await h.close();}
}));

test('submit verifies the exact instruction top-level or inside Swig and syncs Byte',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('submit');
    const who=await h.bettor();
    const intent=await h.prepared(who,identity,{amount:'1000000'});
    const signature=await h.land(who,intent);
    const landed=h.fixture.state.transactions.get(signature)!;
    const clone=(signature:string,tx:VersionedTransactionResponse)=>{h.fixture.state.transactions.set(signature,tx);return signature;};
    const failed=clone(fakeSignature(),{...landed,meta:{...landed.meta!,err:{InstructionError:[0,{Custom:6003}]}}});
    assert.equal((await h.submit(who,intent,failed)).status,409);
    const late=clone(fakeSignature(),{...landed,blockTime:landed.blockTime!+600});
    assert.equal((await h.submit(who,intent,late)).status,409);
    const other=swigExecution(buildPlaceBetToken({market:m.chain.market,bettor:who.wallet,option:0,amount:1_000_001n,nonce:0n,minWeight:0n}),who.wallet);
    assert.equal((await h.submit(who,intent,clone(fakeSignature(),other))).status,409);
    assert.equal(await h.status(who,intent),'prepared');
    assert.ok(!h.fixture.state.calls.some(entry=>entry.includes('chain-sync')));

    const accepted=await h.submit(who,intent,signature);
    assert.equal(accepted.status,200);
    assert.equal(accepted.body.signature,signature);
    assert.ok(h.fixture.state.calls.includes(`POST /api/predictions/${m.id}/chain-sync?wallet=${who.wallet}`));

    // A Crossmint (Swig) wallet runs the same instruction by CPI.
    const swig=await h.bettor();
    const swigIntent=await h.prepared(swig,identity,{amount:'2000000'});
    const execution=swigExecution(toInstruction(swigIntent.instruction),swig.wallet);
    const swigSignature=clone(execution.transaction.signatures[0],execution);
    const result=await h.submit(swig,swigIntent,swigSignature);
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.equal(await h.status(swig,swigIntent),'confirmed');
  }finally{await h.close();}
}));

test('broadcast relays only the wallet-signed prepared instruction',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('broadcast');
    const who=await h.bettor();
    const intent=await h.prepared(who,identity,{amount:'1000000'});
    const ix=toInstruction(intent.instruction);
    const broadcast=async(target:Intent,tx:Transaction)=>h.call('POST',`${BYTE}/${target.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')});
    const sponsor=Keypair.generate();
    assert.equal((await broadcast(intent,await h.signed(who,[ix],[sponsor,who.keypair]))).status,422,'another fee payer');
    assert.equal((await broadcast(intent,await h.signed(who,[ComputeBudgetProgram.setComputeUnitLimit({units:200_000}),ix]))).status,422,'extra instruction');
    const altered=buildPlaceBetToken({market:m.chain.market,bettor:who.wallet,option:0,amount:1_000_001n,nonce:0n,minWeight:0n});
    assert.equal((await broadcast(intent,await h.signed(who,[altered]))).status,422,'altered data');
    assert.equal(h.fixture.state.transactions.size,0);

    const expired=await h.prepared(who,identity,{amount:'3000000'});
    await database.pool.query("UPDATE plot_managed_intents SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);
    assert.equal((await broadcast(expired,await h.signed(who,[toInstruction(expired.instruction)]))).status,409,'expired intent');
    assert.equal(h.fixture.state.transactions.size,0);

    const relayed=await broadcast(intent,await h.signed(who,[ix]));
    assert.equal(relayed.status,200,JSON.stringify(relayed.body));
    const signature=relayed.body.signature as string;
    assert.ok(h.fixture.state.transactions.has(signature));
    // Broadcasting does not mark the intent; the client submits the signature next.
    assert.equal(await h.status(who,intent),'prepared');
    assert.equal((await h.submit(who,intent,signature)).status,200);
    assert.equal(await h.status(who,intent),'confirmed');
  }finally{await h.close();}
}));

test('chain-sync finds the Byte market of a bet without reading every open market each time',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {m,identity}=await h.market('synced'),{m:other}=await h.market('other');
    const reads=()=>h.fixture.state.calls.filter(entry=>entry===`GET /api/partner/markets/${other.id}`).length;
    for(let round=0;round<2;round++){
      const who=await h.bettor(),intent=await h.prepared(who,identity,{amount:'1000000'});
      assert.equal((await h.submit(who,intent,await h.land(who,intent))).status,200);
      assert.ok(h.fixture.state.calls.includes(`POST /api/predictions/${m.id}/chain-sync?wallet=${who.wallet}`));
      h.clock.now+=4_000; // past the 3 s market cache
    }
    assert.ok(reads()<=1,`the other market was read ${reads()} times`);
  }finally{await h.close();}
}));

test('a broadcast the network refuses answers preflight_rejected and leaves the intent open',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('preflight');
    const who=await h.bettor();
    const intent=await h.prepared(who,identity,{amount:'1000000'});
    const tx=await h.signed(who,[toInstruction(intent.instruction)]);
    const broadcast=()=>h.call('POST',`${BYTE}/${intent.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')});
    h.fixture.state.balances[associatedTokenAddress(who.wallet)]=0n;
    const refused=await broadcast();
    assert.equal(refused.status,422,JSON.stringify(refused.body));
    assert.equal(refused.body.code,'preflight_rejected');
    assert.ok(!JSON.stringify(refused.body).includes('insufficient'),'the RPC error stays on the server');
    assert.equal(await h.status(who,intent),'prepared');
    assert.equal(h.fixture.state.transactions.size,0);
    // An unreachable RPC is no proof the bet was refused.
    h.state.rpcDown=true;
    const unknown=await broadcast();
    assert.notEqual(unknown.status,422);
    assert.notEqual(unknown.body.code,'preflight_rejected');
  }finally{await h.close();}
}));

test('an unsigned bet that can no longer land becomes failed on submit or reconcile',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('abandoned');
    const who=await h.bettor();
    const intent=await h.prepared(who,identity,{amount:'1000000'});
    const signature=bs58.encode((await h.signed(who,[toInstruction(intent.instruction)])).signature!); // never landed
    const reconcile=(target:Intent)=>h.call('POST',`${BYTE}/${target.id}/reconcile`,who.token);
    const expire=(target:Intent,minutes:number)=>database.pool.query(`UPDATE plot_managed_intents SET expires_at=now()-interval '${minutes} minutes' WHERE id=$1`,[target.id]);
    // Just expired: a transaction signed in time may still land with its blockhash, so it stays open.
    await expire(intent,1);
    assert.equal((await reconcile(intent)).body.status,'prepared');
    assert.equal((await h.submit(who,intent,signature)).status,409);
    // Past the blockhash lifetime, with nothing ever written to its bet account, it can never land.
    await expire(intent,4);
    const submitted=await h.submit(who,intent,signature);
    assert.equal(submitted.status,200,JSON.stringify(submitted.body));
    assert.equal(submitted.body.status,'failed');
    assert.equal((await reconcile(intent)).body.status,'failed');
    assert.equal((await h.submit(who,intent,signature)).body.status,'failed','asking again keeps the answer');

    // A bet whose account saw a transaction is never failed, however late the client asks.
    const landed=await h.prepared(who,identity,{amount:'1000000'});
    await h.land(who,landed);
    await expire(landed,10);
    assert.equal((await reconcile(landed)).body.status,'prepared');
    assert.equal(await h.status(who,landed),'prepared');
  }finally{await h.close();}
}));

test('a signed bet that lands but fails on-chain becomes failed and frees the next bet at the same nonce',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const {identity}=await h.market('failedonchain');
    const who=await h.bettor();
    const intent=await h.prepared(who,identity,{amount:'1000000'});
    const tx=await h.signed(who,[toInstruction(intent.instruction)]);
    const relayed=await h.call('POST',`${BYTE}/${intent.id}/broadcast`,who.token,{transaction:tx.serialize().toString('base64')});
    assert.equal(relayed.status,200,JSON.stringify(relayed.body));
    const signature=relayed.body.signature as string;
    // Preflight passed, then the pool filled before it ran (6016): it landed with an error and charged nothing.
    (h.fixture.state.transactions.get(signature) as {meta:{err:unknown}}).meta.err={InstructionError:[0,{Custom:6016}]};
    h.fixture.state.accounts.delete(intent.instruction.accounts[4].pubkey);
    const reconcile=(target:Intent)=>h.call('POST',`${BYTE}/${target.id}/reconcile`,who.token);

    // Another intent cannot claim that failed transaction: it carries a different instruction.
    const other=await h.prepared(who,identity,{amount:'2000000'});
    assert.equal((await h.submit(who,other,signature)).status,409);
    assert.equal(await h.status(who,other),'prepared');

    const submitted=await h.submit(who,intent,signature);
    assert.equal(submitted.status,200,JSON.stringify(submitted.body));
    assert.deepEqual(submitted.body,{signature,status:'failed'});
    assert.equal(await h.status(who,intent),'failed');
    assert.equal((await reconcile(intent)).body.status,'failed');
    assert.equal((await h.submit(who,intent,signature)).body.status,'failed','asking again keeps the answer');
    assert.equal((await h.submit(who,intent,fakeSignature())).status,409,'another signature never replaces it');
    // A failed bet is no position and does not move the nonce.
    assert.deepEqual((await h.call('GET','/account?providerId=byte-usdc-devnet',who.token)).body.positions,[]);

    // The next bet reuses nonce 0. Unsigned and past its blockhash, the failed transaction on its bet account is no proof it landed.
    const unsigned=await h.prepared(who,identity,{amount:'1000000',sequence:'0'});
    await database.pool.query(`UPDATE plot_managed_intents SET expires_at=now()-interval '4 minutes' WHERE id=$1`,[unsigned.id]);
    assert.equal((await reconcile(unsigned)).body.status,'failed');

    const retry=await h.prepared(who,identity,{amount:'1500000',sequence:'0'});
    const landed=await h.submit(who,retry,await h.land(who,retry));
    assert.equal(landed.status,200,JSON.stringify(landed.body));
    assert.equal(await h.status(who,retry),'confirmed');
  }finally{await h.close();}
}));

test('PLOT managed-intent routes still go to PLOT',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const who=await h.bettor(),id=randomUUID();
    assert.equal((await h.call('POST','/managed-intents',who.token,{operation:'place_prediction'},randomUUID())).status,200);
    assert.equal((await h.call('GET',`/managed-intents/${id}`,who.token)).status,200);
    assert.equal((await h.call('POST',`/managed-intents/${id}/submit`,who.token,{signature:'s'})).status,200);
    assert.equal((await h.call('POST',`/managed-intents/${id}/reconcile`,who.token,{})).status,200);
    assert.equal((await h.call('POST','/providers/solana-devnet/managed-intents',who.token,{operation:'place_prediction'},randomUUID())).status,200);
    assert.deepEqual(h.plotCalls,['intent.prepare','intent.get','intent.submit','intent.reconcile','intent.prepare']);
    assert.equal((await h.call('POST','/providers/Bad_Id/managed-intents',who.token,{})).status,400);
    assert.equal((await h.call('POST','/providers/unknown/managed-intents',who.token,{})).status,503);
  }finally{await h.close();}
}));
