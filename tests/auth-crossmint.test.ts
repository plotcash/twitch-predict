import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {Keypair} from '@solana/web3.js';
import {Points} from '../src/points.js';
import {Auth} from '../src/auth.js';
import {createCrossmintSessionVerifier,crossmintConfig,type CrossmintConfig} from '../src/crossmint-session.js';

const wallet=Keypair.generate().publicKey.toBase58();
const jwt='aaa.bbb.ccc';
const config:CrossmintConfig={clientApiKey:'ck_staging_x',serverApiKey:'sk_staging_x',projectId:'project-1',environment:'staging'};

function stubFetch(response:{status?:number;body?:unknown},calls:{url:string;headers:Record<string,string>}[]=[]){
  return (async(url:string|URL,init?:RequestInit)=>{
    calls.push({url:String(url),headers:init?.headers as Record<string,string>});
    return new Response(JSON.stringify(response.body??{}),{status:response.status??200});
  }) as typeof fetch;
}

test('the server resolves the wallet of the verified JWT holder through the me locator',async()=>{
  const calls:{url:string;headers:Record<string,string>}[]=[];
  const verify=createCrossmintSessionVerifier(config,{verifyJwt:async()=>({sub:'user-123'}),request:stubFetch({body:{address:wallet,chainType:'solana',type:'smart'}},calls)});
  assert.deepEqual(await verify(jwt),{userId:'user-123',wallet});
  assert.equal(calls[0].url,'https://staging.crossmint.com/api/2025-06-09/wallets/me:solana:smart');
  assert.equal(calls[0].headers['X-API-KEY'],'ck_staging_x');
  assert.equal(calls[0].headers.Authorization,`Bearer ${jwt}`);
});

test('an invalid or expired JWT never reaches the wallet lookup',async()=>{
  const calls:{url:string;headers:Record<string,string>}[]=[];
  const verify=createCrossmintSessionVerifier(config,{verifyJwt:async()=>{throw new Error('exp');},request:stubFetch({body:{address:wallet}},calls)});
  await assert.rejects(verify(jwt),/venció/);
  await assert.rejects(verify('not-a-jwt'),/no es válida/);
  assert.equal(calls.length,0);
});

test('a missing, malformed or non-Solana smart wallet is rejected',async()=>{
  const ok=async()=>({sub:'user-123'});
  await assert.rejects(createCrossmintSessionVerifier(config,{verifyJwt:ok,request:stubFetch({status:404})})(jwt),/todavía no tiene/);
  await assert.rejects(createCrossmintSessionVerifier(config,{verifyJwt:ok,request:stubFetch({body:{address:'0xabc'}})})(jwt),/inválida/);
  await assert.rejects(createCrossmintSessionVerifier(config,{verifyJwt:ok,request:stubFetch({body:{address:wallet,chainType:'evm'}})})(jwt),/smart wallet Solana/);
  await assert.rejects(createCrossmintSessionVerifier(config,{verifyJwt:async()=>({}),request:stubFetch({body:{address:wallet}})})(jwt),/no identifica/);
});

test('a Crossmint session issues the same Plot session as any wallet login',async()=>{
  const dir=await mkdtemp(`${tmpdir()}/crossmint-auth-`);
  try{
    const points=new Points(dir);await points.load();
    const auth=new Auth(points,undefined,async()=>({userId:'user-123',wallet}));
    const first=await auth.crossmintSession(jwt),again=await auth.crossmintSession(jwt);
    assert.match(first.token,/^[a-f0-9]{64}$/);
    assert.equal(first.account.wallet,wallet);
    assert.equal(again.account.id,first.account.id);
    await assert.rejects(new Auth(points).crossmintSession(jwt),/no está habilitado/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('Crossmint config is off without keys and rejects mismatched or non-staging keys',()=>{
  assert.equal(crossmintConfig({}),null);
  assert.throws(()=>crossmintConfig({CROSSMINT_CLIENT_API_KEY:'nope',CROSSMINT_SERVER_API_KEY:'nope'}),/no son válidas/);
});
