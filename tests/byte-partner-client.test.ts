import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BytePartnerClient,ByteError} from '../src/markets/byte/partner-client.js';

const KEY='byte-test-only';
const SECRET_BODY='upstream-secret-detail';
const PROGRAM='24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK';
const MINT='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MARKET_ACCOUNT='ATVmyWd5wa2CqZx3sJ5hYdCm5Cq3iE5mPvvpz2B3xUmx';

type Call={url:string;init:RequestInit};
type Reply=Response|(()=>Response|Promise<Response>);

function stub(...replies:Reply[]){
  const calls:Call[]=[];
  const fetch=(async(input:string|URL|Request,init:RequestInit={})=>{
    calls.push({url:String(input),init});
    const next=replies.length>1?replies.shift()!:replies[0];
    if(!next)throw new Error('no reply');
    return typeof next==='function'?next():next.clone();
  }) as typeof globalThis.fetch;
  return {calls,fetch};
}

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

function config(overrides:Record<string,unknown>={},usdc:Record<string,unknown>={}){
  return {enabled:true,sol:{
    programId:PROGRAM,cluster:'devnet',rpcUrl:'https://api.devnet.solana.com',maxBet:1_000_000_000,maxPool:10_000_000_000,
    usdcMaxBet:25_000_000,usdcMaxPool:500_000_000,
    byte:{mint:'GXvkexample',decimals:6},
    usdc:{mint:MINT,decimals:6,tokenProgram:TOKEN,sponsor:'8NR76xexample',...usdc},
    ...overrides,
  }};
}

function market(overrides:Record<string,unknown>={}){
  return {id:'pm_abc123',title:'Who wins?',options:['Yes','No'],currency:'usdc',status:'open',bettable:true,
    openMs:1_000,closeMs:61_000,chain:{market:MARKET_ACCOUNT,settled:false},pools:[100_000,'250000'],total:'350000',
    bettors:2,winner:null,invalidReason:null,weightNow:0.986735,...overrides};
}

const createBody={title:'Who wins?',options:['Yes','No'] as [string,string],windowSecs:60,currency:'usdc' as const};
const header=(call:Call,name:string)=>new Headers(call.init.headers).get(name);

async function rejectsWith(promise:Promise<unknown>,kind:ByteError['kind'],status:number|null){
  const error=await promise.then(()=>undefined,(e:unknown)=>e);
  assert.ok(error instanceof ByteError,`expected ByteError, got ${String(error)}`);
  assert.equal(error.kind,kind);
  assert.equal(error.status,status);
  assert.doesNotMatch(error.message,new RegExp(`${KEY}|${SECRET_BODY}`));
  return error;
}

test('create sends the partner key, idempotency key, usdc currency and refuses redirects',async()=>{
  const {calls,fetch}=stub(json({market:market()}));
  const client=new BytePartnerClient({key:KEY,fetch});
  const created=await client.create(createBody,{idempotencyKey:'req-1'});
  assert.equal(calls.length,1);
  const [call]=calls;
  assert.equal(call.url,'https://app.bytearena.fun/api/partner/markets');
  assert.equal(call.init.method,'POST');
  assert.equal(call.init.redirect,'error');
  assert.ok(call.init.signal instanceof AbortSignal);
  assert.equal(header(call,'authorization'),`Bearer ${KEY}`);
  assert.equal(header(call,'idempotency-key'),'req-1');
  assert.deepEqual(JSON.parse(String(call.init.body)),{title:'Who wins?',options:['Yes','No'],windowSecs:60,currency:'usdc'});
  assert.equal(created.id,'pm_abc123');
  assert.equal(created.chain.market,MARKET_ACCOUNT);
});

test('timeouts, 5xx, network failures and invalid JSON are ambiguous',async()=>{
  // AbortSignal.timeout uses an unref'd timer; a real socket keeps the loop alive, so the stub does too.
  const hanging=(async(_input:string|URL|Request,init:RequestInit={})=>new Promise<Response>((_resolve,reject)=>{
    const alive=setTimeout(()=>reject(new Error('timeout never fired')),5_000);
    init.signal?.addEventListener('abort',()=>{clearTimeout(alive);reject(init.signal?.reason);});
  })) as typeof fetch;
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:hanging,timeoutMs:10}).create(createBody,{idempotencyKey:'t'}),'ambiguous',null);
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(new Response(SECRET_BODY,{status:500})).fetch}).create(createBody,{idempotencyKey:'5'}),'ambiguous',500);
  const offline=(async()=>{throw new TypeError(`fetch failed ${SECRET_BODY}`);}) as typeof fetch;
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:offline}).market('pm_abc123'),'ambiguous',null);
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(new Response(`<html>${SECRET_BODY}`,{status:200})).fetch}).market('pm_abc123'),'ambiguous',null);
});

test('4xx responses are rejected with their status',async()=>{
  for(const status of [401,403,404,409,429]){
    const {fetch}=stub(json({error:SECRET_BODY,key:KEY},status));
    await rejectsWith(new BytePartnerClient({key:KEY,fetch}).resolve('pm_abc123',0),'rejected',status);
  }
});

test('errors and logs never contain the key or the upstream body',async()=>{
  const logged:string[]=[];
  const original={error:console.error,log:console.log};
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  console.log=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try{
    const responses=[json({error:`${SECRET_BODY} ${KEY}`},401),new Response(`${SECRET_BODY} ${KEY}`,{status:502}),new Response(`${SECRET_BODY} ${KEY}`,{status:200})];
    for(const response of responses){
      const client=new BytePartnerClient({key:KEY,fetch:stub(response).fetch});
      const error=await client.invalidate('pm_abc123','timeout').then(()=>undefined,(e:unknown)=>e);
      assert.ok(error instanceof ByteError);
      const text=`${error.message} ${error.stack??''} ${JSON.stringify(error)}`;
      assert.doesNotMatch(text,new RegExp(`${KEY}|${SECRET_BODY}`));
    }
  }finally{
    console.error=original.error;
    console.log=original.log;
  }
  assert.equal(logged.some(line=>line.includes(KEY)||line.includes(SECRET_BODY)),false);
});

test('config is cached for 60 seconds and pinned to the devnet USDC program',async()=>{
  let now=1_000_000;
  const {calls,fetch}=stub(json(config()));
  const client=new BytePartnerClient({key:KEY,fetch,now:()=>now});
  const first=await client.config();
  assert.deepEqual(first,{programId:PROGRAM,cluster:'devnet',usdc:{mint:MINT,decimals:6,tokenProgram:TOKEN},maxBet:25_000_000n,maxPool:500_000_000n,escrow:null});
  assert.equal(calls[0].url,'https://app.bytearena.fun/api/bets/open');
  assert.equal(header(calls[0],'authorization'),null);
  now+=59_999;
  await client.config();
  assert.equal(calls.length,1);
  now+=1;
  await client.config();
  assert.equal(calls.length,2);

  const contradictions=[
    config({programId:'11111111111111111111111111111111'}),
    config({},{mint:'So11111111111111111111111111111111111111112'}),
    config({},{tokenProgram:'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'}),
    config({},{decimals:9}),
    config({cluster:'mainnet-beta'}),
  ];
  for(const body of contradictions){
    const error=await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(json(body)).fetch}).config(),'mismatch',503);
    assert.equal(error.message,'Byte bets are paused.');
  }
});

test('an unreadable config pauses Byte bets; an unreachable one stays ambiguous',async()=>{
  const unreadable=[
    new Response('<html>maintenance</html>',{status:200}),
    json({enabled:true}),
    json(config({usdcMaxBet:'not a number'})),
  ];
  for(const response of unreadable){
    const error=await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(response).fetch}).config(),'mismatch',503);
    assert.equal(error.message,'Byte bets are paused.');
  }
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(new Response('down',{status:502})).fetch}).config(),'ambiguous',502);
  const offline=(async()=>{throw new TypeError('fetch failed');}) as typeof fetch;
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:offline}).config(),'ambiguous',null);
});

test('amounts arrive as bigint from numbers or strings',async()=>{
  const {fetch}=stub(json({market:market()}),json(config({usdcMaxBet:'25000000',usdcMaxPool:500_000_000})));
  const client=new BytePartnerClient({key:KEY,fetch});
  const read=await client.market('pm_abc123');
  assert.deepEqual(read.pools,[100_000n,250_000n]);
  assert.equal(read.total,350_000n);
  assert.equal(read.winner,null);
  const settings=await client.config();
  assert.equal(settings.maxBet,25_000_000n);
  assert.equal(settings.maxPool,500_000_000n);
  // Byte sends weightNow as a decimal, or null once the market closes: neither may break the read.
  for(const weightNow of [0.986735,null]){
    const other=new BytePartnerClient({key:KEY,fetch:stub(json({market:market({weightNow})})).fetch});
    assert.equal((await other.market('pm_abc123')).total,350_000n);
  }
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(json({market:market({total:'1.5'})})).fetch}).market('pm_abc123'),'ambiguous',null);
});

test('market reads are cached for 3 seconds per id',async()=>{
  let now=0;
  const {calls,fetch}=stub(json({market:market()}));
  const client=new BytePartnerClient({key:KEY,fetch,now:()=>now});
  await client.market('pm_abc123');
  now+=2_999;
  await client.market('pm_abc123');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://app.bytearena.fun/api/partner/markets/pm_abc123');
  assert.equal(header(calls[0],'authorization'),`Bearer ${KEY}`);
  now+=1;
  await client.market('pm_abc123');
  assert.equal(calls.length,2);
});

test('resolve and invalidate post to the partner market',async()=>{
  const {calls,fetch}=stub(json({market:market({status:'resolved',winner:1})}));
  const client=new BytePartnerClient({key:KEY,fetch});
  await client.resolve('pm_abc123',1);
  await client.invalidate('pm_abc123','Twitch canceled');
  assert.deepEqual(calls.map(call=>[call.url,call.init.method,JSON.parse(String(call.init.body))]),[
    ['https://app.bytearena.fun/api/partner/markets/pm_abc123/resolve','POST',{winner:1}],
    ['https://app.bytearena.fun/api/partner/markets/pm_abc123/invalidate','POST',{reason:'Twitch canceled'}],
  ]);
});

test('BYTE_BASE_URL must be HTTPS without credentials, query or hash',()=>{
  for(const base of ['http://example.com','https://user:pass@app.bytearena.fun','https://:secret@app.bytearena.fun','https://app.bytearena.fun/?x=1','https://app.bytearena.fun/#x']){
    assert.throws(()=>new BytePartnerClient({key:KEY,base}),(e:unknown)=>e instanceof Error&&!e.message.includes(KEY),base);
  }
  assert.doesNotThrow(()=>new BytePartnerClient({key:KEY,base:'http://127.0.0.1:4010'}));
  assert.doesNotThrow(()=>new BytePartnerClient({key:KEY,base:'http://localhost:4010/'}));
});

test('chainSync is best effort, unauthenticated and never throws',async()=>{
  const {calls,fetch}=stub(json({ok:true}));
  await new BytePartnerClient({key:KEY,fetch,base:'http://localhost:4010/'}).chainSync('pm_abc123','Wallet 1');
  assert.equal(calls[0].url,'http://localhost:4010/api/predictions/pm_abc123/chain-sync?wallet=Wallet%201');
  assert.equal(calls[0].init.method,'POST');
  assert.equal(header(calls[0],'authorization'),null);
  const failures:typeof fetch[]=[
    (async()=>{throw new Error('offline');}) as typeof fetch,
    stub(new Response('nope',{status:500})).fetch,
    stub(new Response('nope',{status:404})).fetch,
    stub(new Response('<html>',{status:200})).fetch,
  ];
  for(const failing of failures)await assert.doesNotReject(new BytePartnerClient({key:KEY,fetch:failing}).chainSync('pm_abc123','wallet'));
});

const ESCROW='BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ';
const quote=(overrides:Record<string,unknown>={})=>({open:true,min:'1000000',room:25_000_000,max:'50000000',deadline:1_800_000,reason:`ok ${SECRET_BODY}`,...overrides});

test('config reads the Byte escrow when present',async()=>{
  assert.equal((await new BytePartnerClient({key:KEY,fetch:stub(json(config({escrow:ESCROW}))).fetch}).config()).escrow,ESCROW);
  assert.equal((await new BytePartnerClient({key:KEY,fetch:stub(json(config())).fetch}).config()).escrow,null);
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(json(config({escrow:'not an address'}))).fetch}).config(),'mismatch',503);
});

test('incentiveQuote reads base units, unauthenticated and never cached',async()=>{
  // The clock never moves: every read still goes to Byte.
  const {calls,fetch}=stub(json(quote()),json(quote({open:false,max:null,deadline:0})),json(quote({max:undefined})));
  const client=new BytePartnerClient({key:KEY,fetch,now:()=>0});
  assert.deepEqual(await client.incentiveQuote('pm_abc123',1),{open:true,min:1_000_000n,room:25_000_000n,max:50_000_000n,deadline:1_800_000});
  assert.equal(calls[0].url,'https://app.bytearena.fun/api/predictions/pm_abc123/incentive-quote?option=1&bet=0');
  assert.equal(calls[0].init.method,'GET');
  assert.equal(header(calls[0],'authorization'),null);
  assert.deepEqual(await client.incentiveQuote('pm_abc123',1),{open:false,min:1_000_000n,room:25_000_000n,max:null,deadline:0});
  assert.equal((await client.incentiveQuote('pm_abc123',0)).max,null);
  assert.equal(calls.length,3);
});

test('incentiveQuote: unreadable is ambiguous, 4xx rejected, 5xx and timeout ambiguous',async()=>{
  for(const body of [quote({min:'1.5'}),quote({open:'yes'}),quote({deadline:-1}),{error:SECRET_BODY}])
    await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(json(body)).fetch}).incentiveQuote('pm_abc123',0),'ambiguous',null);
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(json({error:SECRET_BODY},404)).fetch}).incentiveQuote('pm_abc123',0),'rejected',404);
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:stub(new Response(SECRET_BODY,{status:503})).fetch}).incentiveQuote('pm_abc123',0),'ambiguous',503);
  const offline=(async()=>{throw new TypeError(`fetch failed ${SECRET_BODY}`);}) as typeof fetch;
  await rejectsWith(new BytePartnerClient({key:KEY,fetch:offline}).incentiveQuote('pm_abc123',0),'ambiguous',null);
});

test('addIncentive posts the option and signature with the partner key and idempotency key',async()=>{
  const {calls,fetch}=stub(json({market:market()}));
  const client=new BytePartnerClient({key:KEY,fetch});
  await client.addIncentive('pm_abc123',{option:1,tx:'5igSignature'},{idempotencyKey:'intent-1'});
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://app.bytearena.fun/api/partner/markets/pm_abc123/incentives');
  assert.equal(calls[0].init.method,'POST');
  assert.equal(header(calls[0],'authorization'),`Bearer ${KEY}`);
  assert.equal(header(calls[0],'idempotency-key'),'intent-1');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)),{option:1,tx:'5igSignature'});
});

test('addIncentive: 4xx rejected, 5xx and timeout ambiguous, never relaying the body',async()=>{
  const add=(fetch:typeof globalThis.fetch,timeoutMs?:number)=>new BytePartnerClient({key:KEY,fetch,timeoutMs}).addIncentive('pm_abc123',{option:0,tx:'sig'},{idempotencyKey:'intent-1'});
  for(const status of [400,401,404])await rejectsWith(add(stub(json({error:`${SECRET_BODY} ${KEY}`},status)).fetch),'rejected',status);
  for(const status of [500,502,503])await rejectsWith(add(stub(new Response(`${SECRET_BODY} ${KEY}`,{status})).fetch),'ambiguous',status);
  const hanging=(async(_input:string|URL|Request,init:RequestInit={})=>new Promise<Response>((_resolve,reject)=>{
    const alive=setTimeout(()=>reject(new Error('timeout never fired')),5_000);
    init.signal?.addEventListener('abort',()=>{clearTimeout(alive);reject(init.signal?.reason);});
  })) as typeof fetch;
  await rejectsWith(add(hanging,10),'ambiguous',null);
});

test('addIncentive: any 2xx is a registration, with or without a JSON body',async()=>{
  const add=(reply:Response)=>new BytePartnerClient({key:KEY,fetch:stub(reply).fetch}).addIncentive('pm_abc123',{option:0,tx:'sig'},{idempotencyKey:'intent-1'});
  for(const reply of [new Response(null,{status:201}),new Response(null,{status:204}),new Response('<html>ok</html>',{status:200}),json({ok:true},202)])await add(reply);
});

test('addIncentive: a 409 counts as recorded only when the market lists that signature on that option',async()=>{
  const conflict=()=>json({error:'that deposit was already used'},409);
  const listing=(incentives:unknown)=>json({market:market({incentives,incentiveTotals:[500000,0]})});
  const add=(...replies:Reply[])=>{const s=stub(...replies);return {calls:s.calls,done:new BytePartnerClient({key:KEY,fetch:s.fetch}).addIncentive('pm_abc123',{option:0,tx:'sig'},{idempotencyKey:'intent-1'})};};
  const recorded=add(conflict,listing([{option:0,tx:'sig'}]));
  await recorded.done;
  assert.match(recorded.calls[1].url,/\/api\/partner\/markets\/pm_abc123$/);
  await rejectsWith(add(conflict,listing([{option:1,tx:'sig'},{option:0,tx:'other'}])).done,'rejected',409);
  await rejectsWith(add(conflict,json({market:{}})).done,'ambiguous',null);
});

test('addIncentive: 408 and 429 are ambiguous, so the worker retries them',async()=>{
  const add=(status:number)=>new BytePartnerClient({key:KEY,fetch:stub(new Response(`${SECRET_BODY} ${KEY}`,{status})).fetch}).addIncentive('pm_abc123',{option:0,tx:'sig'},{idempotencyKey:'intent-1'});
  for(const status of [408,429])await rejectsWith(add(status),'ambiguous',status);
});

test('a market with incentives is read again after adding one',async()=>{
  const {calls,fetch}=stub(json({market:market({incentiveTotals:[0,0]})}),json({market:market()}),json({market:market({incentiveTotals:[0,1_000_000]})}));
  const client=new BytePartnerClient({key:KEY,fetch,now:()=>0});
  assert.deepEqual((await client.market('pm_abc123')).incentives?.totals,[0n,0n]);
  await client.addIncentive('pm_abc123',{option:1,tx:'sig'},{idempotencyKey:'intent-1'});
  assert.deepEqual((await client.market('pm_abc123')).incentives?.totals,[0n,1_000_000n]);
  assert.equal(calls.length,3);
});
