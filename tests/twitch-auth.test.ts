import {grantStreamer} from './fixtures/streamer-role.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Accounts} from '../src/cloud/accounts.js';
import {withDatabase,sqlOptions} from './fixtures/database.js';
import {TwitchAuth} from '../src/twitch-auth.js';
const config={clientId:'test-client',clientSecret:'server-only-secret',origin:'https://twitch-predict.localhost:1357'};
const fixture=(run:(p:Accounts)=>Promise<void>)=>withDatabase((_db,p)=>run(p));
function transport(options:{clientId?:string;userId?:string;deny?:boolean}={}){const calls:string[]=[];const request:typeof fetch=async(input,init)=>{const url=String(input);calls.push(url);if(url.endsWith('/token')){assert.equal(new URLSearchParams(init?.body as URLSearchParams).get('client_secret'),config.clientSecret);return options.deny?Response.json({error:'bad-code'},{status:400}):Response.json({access_token:'transient-token',refresh_token:'transient-refresh',token_type:'bearer'});}if(url.endsWith('/validate'))return Response.json({client_id:options.clientId??config.clientId,user_id:'12345',login:'streamer_test',expires_in:3600});if(url.endsWith('/users'))return Response.json({data:[{id:options.userId??'12345',login:'streamer_test',display_name:'Streamer Test'}]});return new Response(null,{status:200});};return {request,calls};}
const state=(url:string)=>new URL(url).searchParams.get('state')!;
test('OAuth binds verified channel to original wallet, persists identity and never stores Twitch tokens',sqlOptions,()=>fixture(async(p)=>{
  const a=await p.walletLogin('wallet-a');const t=transport(),auth=new TwitchAuth(p,config,t.request);const start=await auth.start(a.token);assert.equal(new URL(start.url).searchParams.get('scope'),'');assert.equal(new URL(start.url).searchParams.get('redirect_uri'),auth.callbackUrl);
  const ticket=await auth.callback(state(start.url),start.cookie,'code');assert.equal((await p.me(a.token)).twitch,null);await auth.complete(a.token,ticket,start.cookie);
  assert.equal((await p.me(a.token)).twitch?.id,'12345');assert.deepEqual((await p.me(a.token)).streamerChannels,[]);await grantStreamer(p,a.token);assert.deepEqual((await p.me(a.token)).streamerChannels,['streamer_test']);assert.ok((await p.channels()).includes('streamer_test'));
  const stored=JSON.stringify((await p.database.query('SELECT * FROM plot_private.account_identities WHERE namespace=$1',[p.database.namespace])).rows);for(const secret of ['transient-token','transient-refresh','server-only-secret'])assert.ok(!stored.includes(secret));assert.ok(t.calls.some(c=>c.endsWith('/revoke')));
  const loaded=new Accounts(p.database);assert.equal((await loaded.me(a.token)).twitch?.login,'streamer_test');await assert.rejects(auth.complete(a.token,ticket,start.cookie),/cuenta cambió/);
}));
test('state, browser cookie, expiry, callback replay and wallet switching cannot link accounts',sqlOptions,()=>fixture(async p=>{
  const a=await p.walletLogin('wallet-a'),b=await p.walletLogin('wallet-b');let clock=Date.now();const t=transport(),auth=new TwitchAuth(p,config,t.request,()=>clock);const first=await auth.start(a.token);
  await assert.rejects(auth.callback('forged',first.cookie,'code'),/venció/);await assert.rejects(auth.callback(state(first.url),'wrong-browser','code'),/venció/);assert.equal(t.calls.length,0);
  const ticket=await auth.callback(state(first.url),first.cookie,'code');await assert.rejects(auth.callback(state(first.url),first.cookie,'code'),/venció/);
  await assert.rejects(auth.complete(b.token,ticket,first.cookie),/cuenta cambió/);await assert.rejects(auth.complete(a.token,ticket,'wrong-browser'),/cuenta cambió/);assert.equal((await p.me(b.token)).twitch,null);
  await auth.complete(a.token,ticket,first.cookie);const expired=await auth.start(a.token);clock+=600001;await assert.rejects(auth.callback(state(expired.url),expired.cookie,'code'),/venció/);
}));
test('provider cancellation, wrong client, conflicting identity and exchange errors never grant ownership',sqlOptions,()=>fixture(async p=>{
  const a=await p.walletLogin('wallet-a');for(const options of [{clientId:'different-app'},{userId:'99999'},{deny:true}]){const t=transport(options),auth=new TwitchAuth(p,config,t.request),s=await auth.start(a.token);await assert.rejects(auth.callback(state(s.url),s.cookie,'code'));assert.equal((await p.me(a.token)).twitch,null);if(!options.deny)assert.ok(t.calls.some(c=>c.endsWith('/revoke')));}
  const t=transport(),auth=new TwitchAuth(p,config,t.request),s=await auth.start(a.token);await assert.rejects(auth.callback(state(s.url),s.cookie,undefined,true),/Cancelaste/);assert.equal(t.calls.length,0);
  await assert.rejects(new TwitchAuth(p,{...config,clientSecret:''}).start(a.token),/configurar/);
}));
