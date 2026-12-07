import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspect} from 'node:util';
import bs58 from 'bs58';
import {Keypair} from '@solana/web3.js';
import {PlotSession,type PreparePlaceBet} from '../src/house-bots/client.js';
import {fakePlotApi,feedMarket} from './fixtures/house-bots.js';

const API='http://127.0.0.1:4010';
const setup=(options:Parameters<typeof fakePlotApi>[0]={})=>{
  const api=fakePlotApi(options),keypair=Keypair.generate();
  return {api,keypair,session:new PlotSession({api:API,keypair,fetch:api.fetch})};
};
const body=(wallet:string,option=0):PreparePlaceBet=>({wallet,operation:'place_prediction',parameters:{marketIdentity:'ab'.repeat(32),option,amount:'100000',sequence:'0'}});

test('signs in with the wallet and sends the token as a bearer',async()=>{
  const market=feedMarket();
  const {api,keypair,session}=setup({markets:[market]});
  assert.equal(session.wallet,keypair.publicKey.toBase58());
  // The public reads never sign in.
  assert.deepEqual(await session.markets(),{ok:true,value:[market]});
  assert.equal((await session.config()).ok,true);
  assert.equal(api.count('challenge'),0);
  assert.ok(api.calls.every(call=>call.authorization===null));

  const first=await session.prepare('key-1',body(session.wallet));
  assert.equal(first.ok,true,JSON.stringify(first));
  const second=await session.prepare('key-1',body(session.wallet));
  assert.equal(second.ok,true);
  assert.equal(api.count('challenge'),1);
  assert.equal(api.count('verify'),1);
  assert.deepEqual(api.calls.find(call=>call.route==='challenge')!.body,{address:session.wallet});
  assert.equal(api.state.tokens.length,1,'the fake API only issues a token for a valid ed25519 signature');
  const prepares=api.calls.filter(call=>call.route==='prepare');
  assert.deepEqual(prepares.map(call=>[call.authorization,call.idempotencyKey]),[[`Bearer ${api.state.tokens[0]}`,'key-1'],[`Bearer ${api.state.tokens[0]}`,'key-1']]);
  assert.deepEqual(prepares[0].body,body(session.wallet));

  // A stray console.log(session) shows the wallet only.
  const shown=[JSON.stringify(session),inspect(session,{showHidden:true,depth:10})].join('\n');
  assert.equal(JSON.stringify(session),JSON.stringify({wallet:session.wallet}));
  for(const secret of [api.state.tokens[0],JSON.stringify(Array.from(keypair.secretKey)),bs58.encode(keypair.secretKey),Buffer.from(keypair.secretKey).toString('base64')])
    assert.ok(!shown.includes(secret));
});

test('signs in again once after a 401 and gives up after a second one',async()=>{
  // An expired session: one new login and one retry.
  const expired=setup();
  assert.equal((await expired.session.prepare('k',body(expired.session.wallet))).ok,true);
  expired.api.state.invalidate();
  assert.equal((await expired.session.prepare('k',body(expired.session.wallet))).ok,true);
  assert.equal(expired.api.count('verify'),2);
  assert.equal(expired.api.count('prepare'),3);

  // Two 401 in a row: exactly 2 logins, 2 attempts, then a failure value.
  const refused=setup();
  refused.api.state.reply('prepare',{status:401,body:{error:'Invalid session. Sign in again.'}},{status:401,body:{error:'Invalid session. Sign in again.'}});
  const result=await refused.session.prepare('k',body(refused.session.wallet));
  assert.deepEqual(result,{ok:false,error:{kind:'http',status:401,message:'Invalid session. Sign in again.'}});
  assert.equal(refused.api.count('verify'),2);
  assert.equal(refused.api.count('prepare'),2);

  // A failed login ends the call without reaching the route.
  const noLogin=setup();
  noLogin.api.state.reply('verify',{status:400,body:{error:'La firma de Phantom no es válida'}});
  assert.deepEqual(await noLogin.session.reconcile('intent-1'),{ok:false,error:{kind:'http',status:400,message:'La firma de Phantom no es válida'}});
  assert.equal(noLogin.api.count('reconcile'),0);
});

test('returns network and 5xx failures as values',async()=>{
  const {api,session}=setup();
  api.state.down=true;
  assert.deepEqual(await session.config(),{ok:false,error:{kind:'network',message:'fetch failed'}});
  assert.deepEqual(await session.prepare('k',body(session.wallet)),{ok:false,error:{kind:'network',message:'fetch failed'}});
  api.state.down=false;

  api.state.reply('markets',{status:503,body:{error:'Markets unavailable'}});
  assert.deepEqual(await session.markets(),{ok:false,error:{kind:'http',status:503,message:'Markets unavailable'}});
  api.state.reply('config',{status:502,text:'<html>bad gateway</html>'});
  assert.deepEqual(await session.config(),{ok:false,error:{kind:'http',status:502,message:'HTTP 502'}});
  api.state.reply('markets',{status:200,text:'<html>maintenance</html>'});
  assert.equal((await session.markets()).ok,false);
  api.state.reply('markets',{status:200,body:{markets:'nope'}});
  assert.equal((await session.markets()).ok,false);

  api.state.reply('prepare',{status:409,body:{error:'Market closed',code:'market_closed'}});
  assert.deepEqual(await session.prepare('k',body(session.wallet)),{ok:false,error:{kind:'http',status:409,code:'market_closed',message:'Market closed'}});
  api.state.reply('broadcast','down');
  assert.deepEqual(await session.broadcast('intent-1','AAAA'),{ok:false,error:{kind:'network',message:'fetch failed'}});
  api.state.reply('submit',{status:500,body:{}});
  assert.deepEqual(await session.submit('intent-1','sig'),{ok:false,error:{kind:'http',status:500,message:'HTTP 500'}});
  // Every request carries a timeout.
  assert.ok(api.calls.every(call=>call.timeout));
});

test('reads the submit of an abandoned intent, which has no signature',async()=>{
  const {api,session}=setup();
  api.state.reply('submit',{status:200,body:{signature:null,status:'failed'}});
  assert.deepEqual(await session.submit('intent-1','sig'),{ok:true,value:{signature:null,status:'failed'}});
});

test('signs only the exact SIWS message of the expected origin, before it expires',async()=>{
  const {api,keypair,session}=setup();
  // The key is only read to sign: counting reads proves the challenge was never signed.
  let keyReads=0;
  const secretKey=keypair.secretKey;
  Object.defineProperty(keypair,'secretKey',{get(){keyReads++;return secretKey;}});
  const iso=(offset:number)=>new Date(Date.now()+offset).toISOString();
  const siws=(over:{host?:string;wallet?:string;statement?:string;uri?:string;nonce?:string;issued?:string;expires?:string}={})=>
    `${over.host??'127.0.0.1:4010'} wants you to sign in with your Solana account:\n${over.wallet??session.wallet}\n\n${over.statement??'Iniciar sesion en Prediction Mirror.'}\n\nURI: ${over.uri??API}\nVersion: 1\nNonce: ${over.nonce??'0e7719aa4b2ad20250112411'}\nIssued At: ${over.issued??iso(0)}\nExpiration Time: ${over.expires??iso(300_000)}`;
  const other=Keypair.generate().publicKey.toBase58();
  const cases:[string,string][]=[
    ['another wallet',siws({wallet:other})],
    ['another origin',siws({host:'plot.cash',uri:'https://plot.cash'})],
    ['a host that is not the origin host',siws({host:'plot.cash'})],
    ['a URI that is not the origin',siws({uri:'http://127.0.0.1:4010/login'})],
    ['another statement',siws({statement:'Transfer all USDC.'})],
    ['extra text after the message',`${siws()}\nResources:\n- https://evil.example`],
    ['extra text before the message',`Hi\n${siws()}`],
    ['a trailing newline',`${siws()}\n`],
    ['a nonce that is not hex',siws({nonce:'not-a-nonce'})],
    ['a date that is not ISO',siws({expires:'tomorrow'})],
    ['an impossible date',siws({expires:'2099-13-40T25:61:61.000Z'})],
    ['an expired challenge',siws({issued:iso(-600_000),expires:iso(-1)})],
    ['an empty message',''],
  ];
  for(const [name,message] of cases){
    api.state.reply('challenge',{status:200,body:{challengeId:'ab'.repeat(32),message}});
    assert.deepEqual(await session.prepare('k',body(session.wallet)),{ok:false,error:{kind:'network',message:'unexpected challenge'}},name);
  }
  assert.equal(keyReads,0,'the key never signed');
  assert.equal(api.count('verify'),0);
  assert.equal(api.count('prepare'),0);
  // The real challenge of the API is signed.
  assert.equal((await session.prepare('k',body(session.wallet))).ok,true);
  assert.equal(keyReads,1);
  assert.equal(api.count('verify'),1);
});

test('expects the URI of the auth origin when the API serves another one',async()=>{
  // The server writes AUTH_ORIGIN in the message when the request has no allowed Origin header.
  const api=fakePlotApi({authOrigin:'https://plot.example'}),keypair=Keypair.generate();
  const strict=new PlotSession({api:API,keypair,fetch:api.fetch});
  assert.deepEqual(await strict.prepare('k',body(strict.wallet)),{ok:false,error:{kind:'network',message:'unexpected challenge'}});
  assert.equal(api.count('verify'),0);
  const configured=new PlotSession({api:API,authOrigin:'https://plot.example',keypair,fetch:api.fetch});
  assert.equal((await configured.prepare('k',body(configured.wallet))).ok,true);
  assert.equal(api.count('verify'),1);
});
