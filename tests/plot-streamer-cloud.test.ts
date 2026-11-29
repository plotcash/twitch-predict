import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {Documents} from '../src/cloud/documents.js';
import {Points} from '../src/points.js';
import {cloudApp} from '../src/cloud/app.js';
import {TwitchProjection} from '../src/cloud/plot/twitch.js';
import type {PlotRouterDependencies} from '../src/cloud/plot/router.js';

const database=process.env.PLOT_STAGING_DATABASE_URL;
test('streamer creates and resolves only their own PLOT market in PostgreSQL',{skip:!database},async()=>{
 const docs=new Documents(database!,`test-${randomUUID()}`);await docs.migrate();
 const points=new Points('',docs);await points.load();const owner=await points.walletLogin('owner-wallet');
 await points.linkTwitch(owner.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});await points.activateStreamer(owner.token);
 const other=await points.walletLogin('other-wallet');const projection=new TwitchProjection(docs.pool,docs.namespace);
 const plot={twitch:projection} as unknown as PlotRouterDependencies;
 const server=cloudApp(docs,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:database,PLOT_NAMESPACE:docs.namespace,PLOT_ONCHAIN_ENABLED:'true'},plot).listen(0,'127.0.0.1');
 await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const post=(path:string,token:string,body:object)=>fetch(base+path,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const input={title:'¿Gana?',options:['Sí','No'],durationSeconds:120,intentId:randomUUID()};
  assert.equal((await post('/api/plot/manage/create',other.token,input)).status,400);
  const created=await post('/api/plot/manage/create',owner.token,input);assert.equal(created.status,201);const market=await created.json();
  assert.equal((await post('/api/plot/manage/create',owner.token,input)).status,201);
  assert.equal((await post('/api/plot/manage/create',owner.token,{...input,title:'Alterado'})).status,400);
  const requestId=randomUUID();assert.equal((await post('/api/plot/manage/action',owner.token,{prediction:market.id,action:'lock',requestId})).status,200);
  assert.equal((await post('/api/plot/manage/action',owner.token,{prediction:market.id,action:'resolve',winner:'1',requestId:randomUUID()})).status,200);
  const rows=await docs.pool.query('SELECT phase,winner,title,outcome_labels FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[docs.namespace,market.id]);
  assert.deepEqual(rows.rows[0],{phase:'resolved',winner:'1',title:'¿Gana?',outcome_labels:{'0':'Sí','1':'No'}});
  assert.equal((await post('/api/points/bet',owner.token,{})).status,409);
 }finally{
  await new Promise<void>(r=>server.close(()=>r()));
  for(const table of ['plot_twitch_events','plot_twitch_markets','documents','leases','request_limits'])await docs.pool.query(`DELETE FROM plot_private.${table} WHERE namespace=$1`,[docs.namespace]);
  await docs.close();
 }
});
