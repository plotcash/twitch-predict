import {mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Database} from '../src/cloud/database.js';
import {cloudApp} from '../src/cloud/app.js';
import {marketStreamHub} from '../src/cloud/market-stream.js';
import {fixtureProvider} from '../tests/fixtures/provider.js';
const url=process.env.PLOT_TEST_DATABASE_URL;
if(!url||!['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname))throw new Error('Playwright requires PLOT_TEST_DATABASE_URL pointing to disposable local PostgreSQL');
await mkdir('.e2e-fixtures',{recursive:true});await mkdir('test-results',{recursive:true});
await writeFile('.e2e-fixtures/twitch-oauth.json',JSON.stringify({id:'12345',login:'fixture_streamer',display_name:'Fixture Streamer'}));
await writeFile('test-results/twitch-fixture.json','[]');
process.env.E2E_SERVER_PID_FILE='.e2e-fixtures/server.pid';
const preload='../tests/fixtures/twitch-preload.mjs';await import(preload);
const database=new Database(url,`e2e-${randomUUID()}`,{env:{}});await database.migrate();
await writeFile('.e2e-fixtures/namespace',database.namespace);
const env={DATABASE_URL:url,AUTH_ORIGIN:'http://twitch-predict.localhost:1358',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',TWITCH_CLIENT_ID:'e2e-client',TWITCH_CLIENT_SECRET:'e2e-only-secret'};
const provider=fixtureProvider({packages:()=>({offers:['1000','3000','5000'].map(amount=>({id:'plot-'+amount,amount,methods:[]})),packages:[],network:'devnet',solEnabled:false,usdcEnabled:false}),config:{id:'solana-devnet',network:'devnet',asset:{id:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE',symbol:'PLOT',decimals:0},execution:'solana',program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'},account:async wallet=>({wallet,balance:'0',positions:[],readStatus:'finalized'})});
const marketStreams=marketStreamHub(),server=cloudApp(database,env,provider,{marketStreams}).listen(1358,'127.0.0.1');
let stopping=false;
for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>{if(stopping)return;stopping=true;marketStreams.closeAll();server.close(()=>{void (async()=>{
 try{await database.query('DELETE FROM plot_private.accounts WHERE namespace=$1',[database.namespace]);const tables=await database.query<{table_name:string}>("SELECT table_name FROM information_schema.columns WHERE table_schema='plot_private' AND column_name='namespace'");for(const {table_name} of tables.rows)if(/^[a-z_]+$/.test(table_name))await database.query(`DELETE FROM plot_private.${table_name} WHERE namespace=$1`,[database.namespace]);}finally{await database.close();}
 })();});});
