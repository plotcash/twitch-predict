import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {getAddressDecoder} from '@solana/kit';
import {Accounts} from '../src/cloud/accounts.js';
import {withDatabase,sqlOptions} from './fixtures/database.js';
import {Auth} from '../src/auth.js';
import {parseSignInMessageText,createSignInMessageText} from '@solana/wallet-standard-util';
function wallet(){const key=generateKeyPairSync('ed25519');const bytes=key.publicKey.export({format:'der',type:'spki'});return {address:getAddressDecoder().decode(bytes.subarray(-32)),signature:(message:string)=>sign(null,Buffer.from(message),key.privateKey).toString('base64')};}
const fixture=(run:(p:Accounts,a:Auth,tick:(ms:number)=>void)=>Promise<void>)=>withDatabase(async(_db,p)=>{let clock=Date.now();await run(p,new Auth(p,()=>clock),ms=>{clock+=ms;});});
const origin='https://twitch-predict.localhost:1357';
test('login message follows SIWS grammar accepted by Phantom, including ASCII statement',sqlOptions,()=>fixture(async(_p,a)=>{
  const w=wallet();const c=await a.challenge(w.address,origin);
  const parsed=parseSignInMessageText(c.message);assert.ok(parsed);
  assert.equal(parsed.domain,new URL(origin).host);assert.equal(parsed.uri,origin);assert.equal(parsed.address,w.address);
  assert.match(parsed.statement!,/^[\x20-\x7e]+$/);
  assert.equal(parsed.chainId,undefined);
  assert.equal(createSignInMessageText(parsed),c.message);
  assert.match(parsed.nonce!,/^[a-zA-Z0-9]{8,}$/);
  assert.equal(Date.parse(parsed.expirationTime!)-Date.parse(parsed.issuedAt!),300000);
}));
test('wallet signature identifies one persistent account across sessions with distinct sessions',sqlOptions,()=>fixture(async(p,a)=>{
  const w=wallet();const c=await a.challenge(w.address,origin);const first=await a.authenticate(c.challengeId,w.signature(c.message),origin);
  const c2=await a.challenge(w.address,origin);const second=await a.authenticate(c2.challengeId,w.signature(c2.message),origin);
  assert.equal(second.account.id,first.account.id);assert.equal((await p.me(first.token)).id,second.account.id);
  const restored=new Accounts(p.database);assert.equal((await restored.me(second.token)).wallet,w.address);
}));
test('web wallet linking preserves the Twitch account',sqlOptions,()=>fixture(async(p,a)=>{
  const viewer=await p.loginWithTwitch({id:'97001',login:'link_viewer',displayName:'Viewer',linkedAt:new Date().toISOString()});
  const w=wallet(),c=await a.challenge(w.address,origin,viewer.token);
  const web=await a.authenticate(c.challengeId,w.signature(c.message),origin);
  assert.equal(web.account.id,viewer.account.id);
  assert.equal((await p.me(viewer.token)).wallet,w.address);
  await assert.rejects(a.authenticate(c.challengeId,w.signature(c.message),origin),/venció/);
}));
test('wrong signature, wrong origin, expired nonce and replay cannot log in',sqlOptions,()=>fixture(async(p,a,tick)=>{
  const w=wallet(),other=wallet();const c=await a.challenge(w.address,origin);
  await assert.rejects(a.authenticate(c.challengeId,other.signature(c.message),origin),/firma/);
  await assert.rejects(a.authenticate(c.challengeId,w.signature(c.message),'https://other.localhost'),/Origen/);
  const result=await a.authenticate(c.challengeId,w.signature(c.message),origin);assert.equal((await p.me(result.token)).wallet,w.address);
  await assert.rejects(a.authenticate(c.challengeId,w.signature(c.message),origin),/venció/);
  const expired=await a.challenge(w.address,origin);tick(300001);await assert.rejects(a.authenticate(expired.challengeId,w.signature(expired.message),origin),/venció/);
}));
test('concurrent proofs cannot mint duplicate accounts or overwrite an existing wallet account',sqlOptions,()=>fixture(async(p,a)=>{
  const w=wallet();const c=await a.challenge(w.address,origin);const proofs=await Promise.allSettled([a.authenticate(c.challengeId,w.signature(c.message),origin),a.authenticate(c.challengeId,w.signature(c.message),origin)]);assert.equal(proofs.filter(r=>r.status==='fulfilled').length,1);
  const first=proofs.find(r=>r.status==='fulfilled');if(first?.status!=='fulfilled')throw new Error('No result');
  const anon=await p.loginWithGoogle({id:'other',displayName:'Other',linkedAt:new Date().toISOString()});const c2=await a.challenge(w.address,origin,anon.token);const known=await a.authenticate(c2.challengeId,w.signature(c2.message),origin);assert.equal(known.account.id,first.value.account.id);assert.notEqual(known.account.id,anon.account.id);assert.equal((await p.me(anon.token)).wallet,null);
}));

test('stored auth documents drop retired flows and Pollar challenges and preserve SIWS challenges',sqlOptions,()=>fixture(async(p)=>{
  const w=wallet();
  const original=new Auth(p),c=await original.challenge(w.address,origin);
  const saved=original.exportState(),retired='a'.repeat(64);
  const old={...saved,pollar:{['b'.repeat(24)]:{expires:Date.now()+60000}},flows:{old:{code:'retired'}},challenges:{...saved.challenges,[retired]:{...saved.challenges[c.challengeId],id:retired,flowId:'old'}}};
  const restored=new Auth(p);restored.importState(old);
  assert.deepEqual(restored.exportState(),saved);
  await assert.rejects(restored.authenticate(retired,w.signature(c.message),origin),/venció/);
  const siws=await restored.authenticate(c.challengeId,w.signature(c.message),origin);
  assert.equal(siws.account.wallet,w.address);
}));
