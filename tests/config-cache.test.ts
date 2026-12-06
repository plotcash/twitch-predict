import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudApp} from '../src/cloud/app.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';
const config={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl};
const scopes={'/api/plot/v1/config':'public','/api/plot/v1/packages':'public','/api/managed-wallet/config':'public','/api/google/config':'public','/api/auth/config':'private','/api/twitch/config':'private'};

test('static config responses are cacheable and identical with or without a session',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.walletLogin('config-wallet');
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  for(const [path,scope] of Object.entries(scopes))for(const origin of [{},{origin:config.AUTH_ORIGIN}] as Record<string,string>[]){
   const bodies=[];
   for(const session of [{},{authorization:`Bearer ${login.token}`}] as Record<string,string>[]){
    const response=await fetch(base+path,{headers:{...origin,...session}}),label=`${path} ${JSON.stringify({...origin,...session})}`;
    assert.equal(response.status,200,label);
    assert.equal(response.headers.get('cache-control'),`${scope}, max-age=300`,label);
    assert.match(response.headers.get('vary')??'',/\bOrigin\b/,label);
    assert.equal(response.headers.get('set-cookie'),null,label);
    bodies.push(await response.text());
   }
   assert.equal(bodies[0],bodies[1],path);
  }
 });
}));

test('config errors and every other response stay no-store',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 await withServer(cloudApp(db,config),async base=>{
  const response=await fetch(base+'/api/managed-wallet/config');
  assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:'Provider unavailable'});assert.equal(response.headers.get('cache-control'),'no-store');
 });
 await withServer(cloudApp(db,config,fixtureProvider({managedWalletConfig:()=>{throw new Error('down');}})),async base=>{
  const response=await fetch(base+'/api/managed-wallet/config');
  assert.notEqual(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 });
 const login=await accounts.walletLogin('config-wallet'),headers={authorization:`Bearer ${login.token}`};
 await withServer(cloudApp(db,config,fixtureProvider()),async base=>{
  for(const [path,init,status] of [['/api/account/me',{headers},200],['/api/account/me',{},401],['/api/health',{},200],['/api/plot/v1/account',{headers},200],['/api/plot/v1/markets',{},undefined]] as const){
   const response=await fetch(base+path,init);
   if(status)assert.equal(response.status,status,path);
   assert.equal(response.headers.get('cache-control'),'no-store',`${path} ${response.status}`);
  }
 });
}));
