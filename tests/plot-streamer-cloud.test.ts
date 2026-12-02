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
 await points.linkTwitch(owner.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
 const other=await points.walletLogin('other-wallet');const projection=new TwitchProjection(docs.pool,docs.namespace);
 const plot={twitch:projection,actor:async(req:import('express').Request)=>{
  const requestPoints=req.res!.locals.context.points as Points;
  const user=requestPoints.me(req.get('authorization')!.slice(7));
  return {...user,isStreamer:!!user.twitch&&requestPoints.streamerChannel(user.twitch.id)?.id===user.twitch.id};
 }} as unknown as PlotRouterDependencies;
 const app=cloudApp(docs,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:database,PLOT_NAMESPACE:docs.namespace,PLOT_ONCHAIN_ENABLED:'true',PLOT_ONCHAIN_TWITCH_ENABLED:'true',PLOT_TWITCH_EVENTSUB_SECRET:'streamer-test-secret-only'},plot);
 const server=app.listen(0,'127.0.0.1');
 await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const post=(path:string,token:string,body:object)=>fetch(base+path,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const input={title:'¿Gana?',options:['Sí','No'],durationSeconds:1800,intentId:randomUUID()};
  assert.equal((await post('/api/plot/manage/create',other.token,input)).status,400);
  assert.equal((await post('/api/plot/manage/create',owner.token,input)).status,400);
  assert.equal((await post('/api/streamer/activate',owner.token,{})).status,404);
  const register={broadcaster:'123',prediction:'other',outcomes:['0','1'],closesAt:'2030-01-01T00:00:00.000Z',timeoutAt:'2030-01-02T00:00:00.000Z'};
  assert.equal((await post('/api/plot/v1/markets',owner.token,register)).status,400);
  await docs.pool.query('INSERT INTO plot_private.account_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[docs.namespace,points.me(owner.token).id]);
  const created=await post('/api/plot/manage/create',owner.token,input);assert.equal(created.status,201);const market=await created.json();
  assert.equal((await post('/api/plot/manage/create',owner.token,input)).status,201);
  assert.equal((await post('/api/plot/manage/create',owner.token,{...input,title:'Alterado'})).status,400);
  const newer=await post('/api/plot/manage/create',owner.token,{...input,title:'Más nuevo',durationSeconds:30,intentId:randomUUID()});
  assert.equal(newer.status,201);const newMarket=await newer.json();
  await projection.register({wallet:'owner-wallet',twitch:{id:'123'}},{...register,prediction:'legacy'});
  await docs.pool.query("UPDATE plot_private.plot_twitch_markets SET created_at=NULL WHERE namespace=$1 AND prediction='legacy'",[docs.namespace]);
  const list=await fetch(base+'/api/plot/v1/markets');
  assert.equal(list.status,200);const listed=(await list.json()).markets as {predictionId:string;broadcasterLogin:string|null;broadcasterName:string|null}[];
  assert.deepEqual(listed.map(m=>m.predictionId),[newMarket.id,market.id,'legacy']);
  // New markets store the login; the legacy row is labelled from the linked streamer account.
  assert.deepEqual(listed.map(m=>[m.broadcasterLogin,m.broadcasterName]),[['streamer','Streamer'],['streamer','Streamer'],['streamer',null]]);
  await docs.pool.query(`INSERT INTO plot_private.plot_twitch_markets
   (namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at)
   SELECT $1,'456','plot-other-'||n,'other','["0","1"]'::jsonb,now()+interval '1 hour',now()+interval '2 hours'
   FROM generate_series(1,100) n`,[docs.namespace]);
  const channelList=await fetch(base+'/api/plot/v1/markets?plotBroadcaster=123');
  assert.equal(channelList.status,200);
  assert.deepEqual((await channelList.json()).markets.map((m:{predictionId:string})=>m.predictionId),[newMarket.id,market.id]);
  const requestId=randomUUID();assert.equal((await post('/api/plot/manage/action',owner.token,{prediction:market.id,action:'lock',requestId})).status,200);
  assert.equal((await post('/api/plot/manage/action',owner.token,{prediction:market.id,action:'resolve',winner:'1',requestId:randomUUID()})).status,200);
  const rows=await docs.pool.query('SELECT phase,winner,title,outcome_labels FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[docs.namespace,market.id]);
  assert.deepEqual(rows.rows[0],{phase:'resolved',winner:'1',title:'¿Gana?',outcome_labels:{'0':'Sí','1':'No'}});
  assert.equal((await post('/api/points/bet',owner.token,{})).status,409);
  await docs.pool.query('UPDATE plot_private.account_roles SET is_streamer=false WHERE namespace=$1',[docs.namespace]);
  assert.equal((await post('/api/plot/manage/action',owner.token,{prediction:newMarket.id,action:'lock',requestId:randomUUID()})).status,400);
  const profile=await fetch(base+'/api/points/me',{headers:{authorization:`Bearer ${owner.token}`}});
  assert.deepEqual((await profile.json()).streamerChannels,[]);
 }finally{
  app.locals.liveMarkets.close();
  await new Promise<void>(r=>server.close(()=>r()));
  for(const table of ['plot_twitch_events','plot_twitch_markets','account_roles','documents','leases','request_limits'])await docs.pool.query(`DELETE FROM plot_private.${table} WHERE namespace=$1`,[docs.namespace]);
  await docs.close();
 }
});
