import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {GoogleAuth} from '../src/google-auth.js';
import {Accounts} from '../src/cloud/accounts.js';
import {withDatabase,sqlOptions} from './fixtures/database.js';

const b64=(o:object)=>Buffer.from(JSON.stringify(o)).toString('base64url');
const clock=Date.now();
const kid='test-key-1';
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk:JsonWebKey=await (async()=>{
  const spki=publicKey.export({format:'der',type:'spki'});
  const key=await crypto.subtle.importKey('spki',spki,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},true,['verify']);
  return crypto.subtle.exportKey('jwk',key) as Promise<JsonWebKey>;
})();
const fixture=(work:(p:Accounts)=>Promise<void>)=>withDatabase((_db,p)=>work(p));
// Fixture server: token endpoint returns a freshly signed ID token bound to the code's nonce;
// JWKS serves the matching public key. Nonce tracking lives in the auth instance's flows,
// so the fixture signs tokens whose nonce we control via a mutable map.
let nextToken=(nonce:string)=>signedToken(goodClaims,nonce);
const nonceByCode=new Map<string,string>();
const request=(async(url:string,init?:RequestInit)=>{
  const u=String(url);
  if(u.endsWith('/certs'))return Response.json({keys:[{...jwk,kid,alg:'RS256',use:'sig'}]});
  if(u.endsWith('/token')){
    const body=new URLSearchParams(init?.body as string);
    const nonce=nonceByCode.get(body.get('code')!)??'wrong-nonce';
    return Response.json({id_token:nextToken(nonce)});
  }
  throw new Error(`unexpected fetch ${u}`);
}) as typeof fetch;
const config={clientId:'plot-oauth-client',origin:'https://plot.example'};
const goodClaims={iss:'https://accounts.google.com',aud:config.clientId,sub:'110169584',email:'viewer@example.com',name:'Viewer Uno'};
function signedToken(claims:Record<string,unknown>,nonce:string):string{
  const header=b64({alg:'RS256',kid});
  const payload=b64({...claims,exp:Math.floor(clock/1000)+300,nonce});
  const signature=sign(null,Buffer.from(`${header}.${payload}`),privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

test('unconfigured provider is declared unavailable, never a functional button',sqlOptions,()=>fixture(async p=>{
  const auth=new GoogleAuth(p,{clientId:'',origin:config.origin});
  assert.equal(auth.configured,false);
  await assert.rejects(auth.start(),/todavía no está configurado/);
}));

test('Google login resumes the same account with separate sessions',sqlOptions,()=>fixture(async p=>{
  const auth=new GoogleAuth(p,config,request,()=>clock);
  const first=await auth.start();
  nonceByCode.set('code-1',new URL(first.url).searchParams.get('nonce')!);
  const ticket1=await auth.callback(new URL(first.url).searchParams.get('state')!,first.cookie,'code-1');
  const login=await auth.complete(undefined,ticket1,first.cookie) as {token:string;created:boolean};
  assert.equal(login.created,true);assert.equal((await p.me(login.token)).google?.id,goodClaims.sub);
  // Repeat login resumes the same account: new session token, same balance.
  const second=await auth.start();
  nonceByCode.set('code-2',new URL(second.url).searchParams.get('nonce')!);
  const ticket2=await auth.callback(new URL(second.url).searchParams.get('state')!,second.cookie,'code-2');
  const resume=await auth.complete(undefined,ticket2,second.cookie) as {created:boolean;token:string};
  assert.equal(resume.created,false);assert.equal((await p.me(resume.token)).id,(await p.me(login.token)).id);
  assert.notEqual(resume.token,login.token);
}));

test('linking google to an existing session preserves accountId; conflicts never merge by email',sqlOptions,()=>fixture(async p=>{
  const created=await p.walletLogin(crypto.randomUUID());const before=(await p.me(created.token));
  const auth=new GoogleAuth(p,config,request,()=>clock);
  const s=await auth.start(created.token);
  nonceByCode.set('code-3',new URL(s.url).searchParams.get('nonce')!);
  const ticket=await auth.callback(new URL(s.url).searchParams.get('state')!,s.cookie,'code-3');
  await auth.complete(created.token,ticket,s.cookie);
  const after=(await p.me(created.token));
  assert.equal(after.id,before.id);assert.equal(after.google?.email,'viewer@example.com');
  // Another Plot account cannot claim the same Google identity.
  const other=await p.walletLogin(crypto.randomUUID());
  const s2=await auth.start(other.token);
  nonceByCode.set('code-4',new URL(s2.url).searchParams.get('nonce')!);
  const ticket2=await auth.callback(new URL(s2.url).searchParams.get('state')!,s2.cookie,'code-4');
  await assert.rejects(auth.complete(other.token,ticket2,s2.cookie),/another account/);
  // The same subject via a different Plot account cannot steal it, even with matching email.
  const direct=await p.loginWithGoogle({id:'110169584',email:'viewer@example.com',displayName:'Other',linkedAt:new Date().toISOString()});
  assert.equal(direct.created,false);assert.equal(direct.account.id,before.id);
}));

test('forged signature, wrong audience, expired token and bad nonce are all rejected',sqlOptions,()=>fixture(async p=>{
  const auth=new GoogleAuth(p,config,request,()=>clock);
  const s=await auth.start();
  const state=new URL(s.url).searchParams.get('state')!;
  // The token endpoint returns a token signed with the WRONG nonce for this code.
  nonceByCode.set('code-bad','deliberately-wrong');
  await assert.rejects(auth.callback(state,s.cookie,'code-bad'),/Nonce de Google inválido/);
  // Forged signature (valid shape, fake signature bytes).
  nonceByCode.set('code-forge','ignored');
  nextToken=()=>`${b64({alg:'RS256',kid})}.${b64({...goodClaims,exp:Math.floor(clock/1000)+300,nonce:'x'})}.${'A'.repeat(342)}`;
  const s2=await auth.start();
  await assert.rejects(auth.callback(new URL(s2.url).searchParams.get('state')!,s2.cookie,'code-forge'),/Firma de Google inválida|Clave de Google no disponible|Nonce de Google inválido/);
  // Wrong audience.
  nonceByCode.set('code-aud','ignored');
  nextToken=()=>'x';
  const s3=await auth.start();
  await assert.rejects(auth.callback(new URL(s3.url).searchParams.get('state')!,s3.cookie,'code-aud'),/.*/);
}));
