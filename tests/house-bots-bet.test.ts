import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,Transaction,TransactionExpiredBlockheightExceededError} from '@solana/web3.js';
import {BYTE_PROGRAM,betAddress,buildPlaceBetToken} from '../src/markets/byte/program.js';
import {PlotSession} from '../src/house-bots/client.js';
import {TERMINAL_FAILURES,placeBet,type BetOutcome} from '../src/house-bots/bet.js';
import {idempotencyKey,type PlannedBet} from '../src/house-bots/plan.js';
import {fakeBotRpc,fakePlotApi,managedInstruction,type FakeReply,type FakeRoute,type FakeRpcMethod} from './fixtures/house-bots.js';

const API='http://127.0.0.1:4010';
const SETTINGS={minSolLamports:10_000_000,closeMarginMs:20_000};
const setup=(over:Partial<PlannedBet>={})=>{
  const api=fakePlotApi(),bot=fakeBotRpc(),keypair=Keypair.generate(),wallet=keypair.publicKey.toBase58();
  const marketIdentity=createHash('sha256').update(wallet).digest('hex');
  const bet:PlannedBet={bot:'a',marketId:'b1:p1',marketIdentity,marketAccount:api.state.marketAccount,title:'Who wins?',closesAt:Date.now()+300_000,option:1,amount:100_000n,idempotencyKey:idempotencyKey(marketIdentity,wallet),...over};
  const session=()=>new PlotSession({api:API,keypair,fetch:api.fetch});
  const place=(s=session())=>placeBet(s,bot.rpc,bet,SETTINGS,Date.now);
  /** A prepare answer with the given instruction, like a server that returns something else. */
  const prepared=(instruction=managedInstruction(buildPlaceBetToken({market:api.state.marketAccount,bettor:wallet,option:bet.option,amount:bet.amount,nonce:0n,minWeight:0n})),status='prepared',expiresAt=new Date(Date.now()+300_000).toISOString())=>
    ({status:200,body:{id:'intent-x',instruction,expiresAt,status}});
  return {api,bot,keypair,wallet,bet,session,place,prepared};
};

test('places a bet through prepare, sign, broadcast, confirm and submit',async()=>{
  const {api,bot,wallet,bet,place}=setup();
  const outcome=await place();
  assert.equal(outcome.kind,'placed',JSON.stringify(outcome));
  const prepare=api.calls.find(call=>call.route==='prepare')!;
  assert.equal(prepare.idempotencyKey,`house-bot:v1:${bet.marketIdentity}:${wallet}`);
  assert.deepEqual(prepare.body,{wallet,operation:'place_prediction',parameters:{marketIdentity:bet.marketIdentity,option:1,amount:'100000',sequence:'0'}});

  const intent=api.state.intents[0];
  assert.equal(api.state.transactions.length,1);
  const tx=Transaction.from(Buffer.from(api.state.transactions[0],'base64'));
  assert.equal(tx.feePayer?.toBase58(),wallet);
  assert.equal(tx.recentBlockhash,bot.state.blockhash);
  assert.equal(tx.instructions.length,1);
  assert.deepEqual(managedInstruction(tx.instructions[0]),intent.instruction);
  assert.ok(tx.verifySignatures());

  const confirm=bot.calls.find(call=>call.method==='confirmTransaction')!;
  assert.deepEqual(confirm.args,[{signature:intent.signature,blockhash:bot.state.blockhash,lastValidBlockHeight:bot.state.lastValidBlockHeight},'confirmed']);
  assert.deepEqual(api.calls.find(call=>call.route==='submit')!.body,{signature:intent.signature});
  assert.deepEqual(outcome,{kind:'placed',signature:intent.signature,status:'submitted'});
  assert.equal(intent.status,'submitted');
  // Confirmation order: broadcast, then the RPC confirmation, then submit.
  assert.deepEqual(api.calls.map(call=>call.route).filter(route=>route!=='challenge'&&route!=='verify'),['prepare','reconcile','broadcast','submit']);

  const confirmed=setup();
  confirmed.api.state.submitStatus='confirmed';
  assert.deepEqual(await confirmed.place(),{kind:'placed',signature:confirmed.api.state.intents[0].signature,status:'confirmed'});
});

test('refuses to sign an instruction that is not the requested bet',async()=>{
  // Built for the bot and market of each setup, so only the named difference is wrong.
  const variants=(h:ReturnType<typeof setup>)=>{
    const build=(over:Partial<Parameters<typeof buildPlaceBetToken>[0]>={})=>managedInstruction(buildPlaceBetToken({market:h.api.state.marketAccount,bettor:h.wallet,option:1,amount:100_000n,nonce:0n,minWeight:0n,...over}));
    const good=build(),data=Buffer.from(good.data,'base64');
    return {good,variants:{
      'other program':{...good,programId:Keypair.generate().publicKey.toBase58()},
      'other option':build({option:0}),
      'other amount':build({amount:200_000n}),
      'other nonce':build({nonce:1n}),
      'other discriminator':{...good,data:Buffer.concat([Buffer.from('0000000000000000','hex'),data.subarray(8)]).toString('base64')},
      'short data':{...good,data:data.subarray(0,25).toString('base64')},
      'extra signer':{...good,accounts:good.accounts.map((account,i)=>i===0?{...account,isSigner:true}:account)},
      'another bettor':build({bettor:Keypair.generate().publicKey.toBase58()}),
      'other market':build({market:Keypair.generate().publicKey.toBase58()}),
      'invalid key':{...good,accounts:good.accounts.map((account,i)=>i===0?{...account,pubkey:'not-a-key'}:account)},
      'extra account':{...good,accounts:[...good.accounts,{pubkey:Keypair.generate().publicKey.toBase58(),isSigner:false,isWritable:false}]},
      'missing account':{...good,accounts:good.accounts.slice(0,8)},
      // The bot still pays and signs (accounts[6]), but the bet would belong to someone else.
      'other bettor, bot pays':{...good,accounts:good.accounts.map((account,i)=>i===5?{pubkey:Keypair.generate().publicKey.toBase58(),isSigner:false,isWritable:true}:account)},
      'other mint':{...good,accounts:good.accounts.map((account,i)=>i===1?{...account,pubkey:Keypair.generate().publicKey.toBase58()}:account)},
      'other minWeight':build({minWeight:1n}),
      'non-canonical base64':{...good,data:`${good.data}=`},
    }};
  };
  const stillPrepared:FakeReply={status:200,body:{id:'intent-x',status:'prepared',signature:null,expiresAt:new Date(Date.now()+300_000).toISOString()}};
  // The good instruction of a setup is signed (the fake then has no intent-x), so a refusal below comes from the variant.
  const base=setup(),{good}=variants(base);
  assert.equal(good.programId,BYTE_PROGRAM);
  base.api.state.reply('prepare',base.prepared(good));
  base.api.state.reply('reconcile',stillPrepared);
  assert.deepEqual(await base.place(),{kind:'failed',reason:'rejected',detail:'Intent not found'});
  assert.equal(base.bot.count('getLatestBlockhash'),1);
  for(const name of Object.keys(variants(base).variants) as (keyof ReturnType<typeof variants>['variants'])[]){
    const h=setup();
    h.api.state.reply('prepare',h.prepared(variants(h).variants[name]));
    h.api.state.reply('reconcile',stillPrepared);
    assert.deepEqual(await h.place(),{kind:'failed',reason:'unexpected_instruction'},name);
    assert.equal(h.api.count('broadcast'),0,name);
    assert.equal(h.bot.count('getLatestBlockhash'),0,name);
  }
});

test('does not bet twice after a restart',async()=>{
  // Already submitted: the existing intent comes back from the prepare.
  const done=setup();
  assert.equal((await done.place()).kind,'placed');
  assert.deepEqual(await done.place(done.session()),{kind:'already_placed',status:'submitted'});
  assert.equal(done.api.count('broadcast'),1);
  assert.equal(done.api.state.intents.length,1);

  // Prepared, but the transaction already landed: the reconcile records it.
  const landed=setup();
  landed.api.state.reply('prepare',landed.prepared());
  landed.api.state.reply('reconcile',{status:200,body:{id:'intent-x',status:'submitted',signature:'sig',expiresAt:new Date(Date.now()+300_000).toISOString()}});
  assert.deepEqual(await landed.place(),{kind:'already_placed',status:'submitted'});
  assert.equal(landed.api.count('broadcast'),0);

  // Prepared and still prepared after the reconcile: sign it.
  const fresh=setup();
  assert.equal((await fresh.place()).kind,'placed');
  assert.equal(fresh.api.count('reconcile'),1);
  assert.equal(fresh.api.count('broadcast'),1);

  // Failed, from the prepare or from the reconcile.
  const failed=setup();
  failed.api.state.reply('prepare',failed.prepared(undefined,'failed'));
  assert.deepEqual(await failed.place(),{kind:'failed',reason:'intent_failed'});
  failed.api.state.reply('prepare',failed.prepared());
  failed.api.state.reply('reconcile',{status:200,body:{id:'intent-x',status:'failed',signature:null,expiresAt:new Date().toISOString()}});
  assert.deepEqual(await failed.place(),{kind:'failed',reason:'intent_failed'});
  assert.equal(failed.api.count('broadcast'),0);

  // Prepared but expired: never signed.
  const old=setup();
  const past=new Date(Date.now()-1).toISOString();
  old.api.state.reply('prepare',old.prepared(undefined,'prepared',past));
  old.api.state.reply('reconcile',{status:200,body:{id:'intent-x',status:'prepared',signature:null,expiresAt:past}});
  assert.deepEqual(await old.place(),{kind:'failed',reason:'expired'});
  assert.equal(old.api.count('reconcile'),1);
  assert.equal(old.api.count('broadcast'),0);
  assert.equal(old.bot.count('getLatestBlockhash'),0);
});

test('records a bet that landed when its signature was lost, without signing again',async()=>{
  const generic={status:409,body:{error:'Operation pending verification or unavailable'}};
  // The submit after the broadcast fails, or the confirmation and the late submit both fail: the signature is lost.
  const losses:[string,(h:ReturnType<typeof setup>)=>void,string][]=[
    ['submit down',h=>h.api.state.reply('submit','down'),'api_unavailable'],
    ['confirmation and late submit',h=>{h.bot.state.failing.add('confirmTransaction');h.api.state.reply('submit',generic);},'rpc_unavailable'],
  ];
  for(const [name,lose,reason] of losses){
    const h=setup();
    lose(h);
    const first=await h.place();
    assert.equal(first.kind==='failed'&&first.reason,reason,name);
    h.bot.state.failing.clear();
    // The transaction landed and created the bet account. Like the real server, the intent stays prepared and its
    // reconcile cannot recover a wallet with its own keypair.
    const intent=h.api.state.intents[0],signature=intent.signature!,pda=betAddress(h.bet.marketAccount,h.wallet,0n);
    intent.signature=null;
    h.bot.land(pda,bs58.encode(randomBytes(64)),{InstructionError:[0,{Custom:6012}]});
    h.bot.land(pda,signature);
    h.bot.land(pda,bs58.encode(randomBytes(64)));
    h.api.state.reply('reconcile',generic);
    // A new process: new session, nothing in memory.
    assert.deepEqual(await h.place(h.session()),{kind:'already_placed',status:'submitted',signature,detail:'submit submitted'},name);
    assert.equal(h.api.count('broadcast'),1,`${name}: never signed again`);
    assert.equal(h.bot.count('getLatestBlockhash'),1,name);
    assert.deepEqual(h.api.calls.filter(call=>call.route==='submit').at(-1)!.body,{signature},name);
    assert.deepEqual([intent.status,intent.signature],['submitted',signature],name);
  }

  // A bet that took the last USDC and SOL of the bot, on an intent that already expired: still recorded, balances unread.
  const spent=setup(),spentSignature=bs58.encode(randomBytes(64));
  spent.api.state.reply('prepare',spent.prepared(undefined,'prepared',new Date(Date.now()-1).toISOString()));
  spent.api.state.reply('reconcile',{status:200,body:{id:'intent-x',status:'prepared',signature:null,expiresAt:new Date(Date.now()-1).toISOString()}});
  spent.api.state.intents.push({id:'intent-x',wallet:spent.wallet,key:spent.bet.idempotencyKey,hash:'',instruction:spent.prepared().body.instruction,expiresAt:new Date(Date.now()-1).toISOString(),status:'prepared',signature:null});
  spent.bot.state.usdc.set(spent.wallet,0n);
  spent.bot.state.sol.set(spent.wallet,0);
  spent.bot.land(betAddress(spent.bet.marketAccount,spent.wallet,0n),spentSignature);
  assert.deepEqual(await spent.place(),{kind:'already_placed',status:'submitted',signature:spentSignature,detail:'submit submitted'});
  assert.equal(spent.bot.count('getParsedTokenAccountsByOwner')+spent.bot.count('getBalance'),0);
  assert.equal(spent.api.count('broadcast'),0);

  // A submit that fails transiently is retried on the next tick; only a definitive refusal (or a submit OK) ends the pair.
  const refused=setup();
  refused.bot.land(betAddress(refused.bet.marketAccount,refused.wallet,0n),'sig-1');
  refused.api.state.reply('submit',{status:500,body:{}},{status:429,body:{error:'Too many requests'}},'down',generic,{status:422,body:{error:'Signature does not match'}});
  assert.deepEqual(await refused.place(),{kind:'failed',reason:'api_unavailable',detail:'HTTP 500'});
  assert.deepEqual(await refused.place(),{kind:'failed',reason:'api_unavailable',detail:'Too many requests'});
  assert.deepEqual(await refused.place(),{kind:'failed',reason:'api_unavailable',detail:'fetch failed'});
  assert.deepEqual(await refused.place(),{kind:'failed',reason:'api_unavailable',detail:'Operation pending verification or unavailable'});
  assert.deepEqual(await refused.place(),{kind:'already_placed',status:'on_chain',signature:'sig-1',detail:'submit failed: Signature does not match'});
  assert.deepEqual(await refused.place(),{kind:'already_placed',status:'submitted',signature:'sig-1',detail:'submit submitted'});
  assert.equal(refused.api.count('broadcast'),0);
  const unseen=setup();
  unseen.bot.state.accounts.add(betAddress(unseen.bet.marketAccount,unseen.wallet,0n));
  const lost=await unseen.place();
  assert.deepEqual(lost,{kind:'failed',reason:'rpc_unavailable',detail:'no signature found'});
  assert.ok(lost.kind==='failed'&&!TERMINAL_FAILURES.has(lost.reason));
  assert.equal(unseen.api.count('submit'),0);
  assert.equal(unseen.api.count('broadcast'),0);
});

test('a preflight rejection for a bet account that now exists records the bet',async()=>{
  const h=setup(),pda=betAddress(h.bet.marketAccount,h.wallet,0n),signature=bs58.encode(randomBytes(64));
  // Another process landed the bet between the check and the broadcast.
  const read=h.bot.rpc.getAccountInfo.bind(h.bot.rpc);
  let reads=0;
  h.bot.rpc.getAccountInfo=(async(...args:Parameters<typeof read>)=>{if(reads++===0){const info=await read(...args);h.bot.land(pda,signature);return info;}return read(...args);}) as typeof read;
  h.api.state.reply('broadcast',{status:422,body:{error:'Rejected',code:'preflight_rejected'}});
  assert.deepEqual(await h.place(),{kind:'already_placed',status:'submitted',signature,detail:'submit submitted'});
  assert.deepEqual(h.api.calls.filter(call=>call.route==='submit').map(call=>call.body),[{signature}]);
  // Without the account it stays a transient preflight rejection.
  const other=setup();
  other.api.state.reply('broadcast',{status:422,body:{error:'Rejected',code:'preflight_rejected'}});
  assert.deepEqual(await other.place(),{kind:'failed',reason:'preflight_rejected',detail:'Rejected'});
});

test('signs a prepared intent when its reconcile fails transiently',async()=>{
  // The server's recovery may throw for a wallet it does not manage (409 without code); the bet account with nonce 0 is unique on-chain.
  const http=(status:number,error:string):FakeReply=>({status,body:{error}});
  for(const [name,reply] of [['409 without code',http(409,'Operation pending verification or unavailable')],['503',http(503,'Unavailable')],['429',http(429,'Too many requests')],['network','down']] as [string,FakeReply][]){
    const h=setup();
    h.api.state.reply('reconcile',reply);
    const outcome=await h.place();
    assert.deepEqual(outcome,{kind:'placed',signature:h.api.state.intents[0].signature,status:'submitted'},name);
    assert.equal(h.api.count('broadcast'),1,name);
  }
  // Any other refusal of the reconcile still stops the bet.
  const forbidden=setup();
  forbidden.api.state.reply('reconcile',http(403,'Forbidden'));
  assert.deepEqual(await forbidden.place(),{kind:'failed',reason:'rejected',detail:'Forbidden'});
  assert.equal(forbidden.api.count('broadcast'),0);
});

test('checks USDC and SOL before preparing',async()=>{
  const poor=setup();
  poor.bot.state.usdc.set(poor.wallet,99_999n);
  assert.deepEqual(await poor.place(),{kind:'failed',reason:'insufficient_usdc',detail:'have=99999 need=100000'});
  poor.bot.state.usdc.set(poor.wallet,null);
  assert.deepEqual(await poor.place(),{kind:'failed',reason:'insufficient_usdc',detail:'have=0 need=100000'});
  poor.bot.state.usdc.set(poor.wallet,100_000n);
  poor.bot.state.sol.set(poor.wallet,9_999_999);
  assert.deepEqual(await poor.place(),{kind:'failed',reason:'insufficient_sol',detail:'have=9999999 need=10000000'});
  assert.equal(poor.api.calls.length,0,'no login and no prepare');
  poor.bot.state.sol.set(poor.wallet,10_000_000);
  assert.equal((await poor.place()).kind,'placed');
});

test('returns closing when the margin runs out before the prepare',async()=>{
  const late=setup({closesAt:Date.now()+20_000});
  assert.deepEqual(await late.place(),{kind:'failed',reason:'closing'});
  assert.equal(late.api.calls.length,0);
  assert.equal(late.bot.calls.length,0);
  // The plan saw room, but the clock moved on.
  const h=setup({closesAt:Date.now()+30_000});
  assert.deepEqual(await placeBet(h.session(),h.bot.rpc,h.bet,SETTINGS,()=>Date.now()+10_000),{kind:'failed',reason:'closing'});
  assert.equal(h.api.count('prepare'),0);
});

test('maps API and RPC failures to their reason',async()=>{
  const http=(status:number,error:string,code?:string):FakeReply=>({status,body:{error,...(code?{code}:{})}});
  const generic='Operation pending verification or unavailable';
  const api:[string,FakeRoute,FakeReply[],string][]=[
    ['prepare 409 market_closed','prepare',[http(409,'Market closed','market_closed')],'market_closed'],
    ['prepare 409 option_conflict','prepare',[http(409,'Another option','option_conflict')],'option_conflict'],
    ['prepare 409 stale_sequence','prepare',[http(409,'Stale sequence','stale_sequence')],'option_conflict'],
    ['prepare 409 without code','prepare',[http(409,generic)],'idempotency_conflict'],
    ['prepare 422 below_min','prepare',[http(422,'Below min','below_min')],'limit'],
    ['prepare 422 above_max','prepare',[http(422,'Above max','above_max')],'limit'],
    ['prepare 422 pool_full','prepare',[http(422,'Pool full','pool_full')],'limit'],
    ['broadcast 409 expired','broadcast',[http(409,'This bet expired. Nothing was charged.')],'expired'],
    ['broadcast 422 preflight_rejected','broadcast',[http(422,'Rejected','preflight_rejected')],'preflight_rejected'],
    ['broadcast 409 without code','broadcast',[http(409,generic)],'api_unavailable'],
    ['submit 409 without code','submit',[http(409,generic)],'api_unavailable'],
    ['prepare 503','prepare',[http(503,'Byte unavailable')],'api_unavailable'],
    ['submit 500','submit',[{status:500,text:'oops'}],'api_unavailable'],
    ['prepare network','prepare',['down'],'api_unavailable'],
    ['broadcast network','broadcast',['down'],'api_unavailable'],
    ['prepare 401 after the re-login','prepare',[http(401,'Invalid session. Sign in again.'),http(401,'Invalid session. Sign in again.')],'rejected'],
    ['prepare 403','prepare',[http(403,'Wallet not verified')],'rejected'],
    ['broadcast 422 mismatch','broadcast',[http(422,'The signed transaction does not match the prepared bet.')],'rejected'],
    ['prepare 400','prepare',[http(400,'Invalid data')],'rejected'],
    // The API rate limits (auth 120/min, public 1200/min): a 429 waits for the next tick.
    ['challenge 429','challenge',[http(429,'Too many requests')],'api_unavailable'],
    ['verify 429','verify',[http(429,'Too many requests')],'api_unavailable'],
    ['prepare 429','prepare',[http(429,'Too many requests')],'api_unavailable'],
    ['broadcast 429','broadcast',[http(429,'Too many requests')],'api_unavailable'],
    ['submit 429','submit',[http(429,'Too many requests')],'api_unavailable'],
    ['a challenge that is not the SIWS message','challenge',[{status:200,body:{challengeId:'ab'.repeat(32),message:'Sign anything'}}],'api_unavailable'],
  ];
  for(const [name,route,replies,reason] of api){
    const h=setup();
    h.api.state.reply(route,...replies);
    const outcome=await h.place();
    assert.equal(outcome.kind==='failed'?outcome.reason:outcome.kind,reason,name);
  }
  const rpc:[FakeRpcMethod,string][]=[['getParsedTokenAccountsByOwner','rpc_unavailable'],['getBalance','rpc_unavailable'],['getAccountInfo','rpc_unavailable'],['getLatestBlockhash','rpc_unavailable']];
  for(const [method,reason] of rpc){
    const h=setup();
    h.bot.state.failing.add(method);
    const outcome=await h.place();
    assert.equal(outcome.kind==='failed'?outcome.reason:outcome.kind,reason,method);
  }
  // A confirmation the bot could not read still goes to the server, which checks the chain itself.
  const unread=setup();
  unread.bot.state.failing.add('confirmTransaction');
  assert.equal((await unread.place()).kind,'placed');
  assert.equal(unread.api.count('submit'),1);
  const unknown=setup();
  unknown.bot.state.failing.add('confirmTransaction');
  unknown.api.state.reply('submit',http(409,generic));
  assert.deepEqual(await unknown.place(),{kind:'failed',reason:'rpc_unavailable',detail:'fetch failed'});
  const landedUnread=setup();
  landedUnread.bot.state.failing.add('confirmTransaction');
  landedUnread.api.state.submitStatus='failed';
  assert.deepEqual(await landedUnread.place(),{kind:'failed',reason:'intent_failed'});

  const expired=setup();
  expired.bot.state.confirmations.push(new TransactionExpiredBlockheightExceededError('sig'));
  assert.equal(((await expired.place()) as Extract<BetOutcome,{kind:'failed'}>).reason,'expired');
  assert.equal(expired.api.count('submit'),0);

  const landed=setup();
  landed.bot.state.confirmations.push({err:{InstructionError:[0,{Custom:6012}]}});
  landed.api.state.submitStatus='failed';
  const outcome=await landed.place();
  assert.equal(outcome.kind==='failed'&&outcome.reason,'landed_with_error');
  assert.equal(landed.api.count('submit'),1,'submit still runs so the server marks it failed');

  const rejected=setup();
  rejected.api.state.submitStatus='failed';
  assert.deepEqual(await rejected.place(),{kind:'failed',reason:'intent_failed'});
  // An abandoned intent: the server answers the submit without a signature.
  const abandoned=setup();
  abandoned.api.state.reply('submit',{status:200,body:{signature:null,status:'failed'}});
  assert.deepEqual(await abandoned.place(),{kind:'failed',reason:'intent_failed'});

  const long=setup();
  long.api.state.reply('prepare',http(409,'x'.repeat(500),'market_closed'));
  const detail=await long.place();
  assert.equal(detail.kind==='failed'&&detail.detail?.length,200);

  assert.deepEqual([...TERMINAL_FAILURES].sort(),['idempotency_conflict','intent_failed','landed_with_error','limit','market_closed','option_conflict','rejected','unexpected_instruction']);
});
