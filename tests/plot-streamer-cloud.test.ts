import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {withDatabase,sqlOptions,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';
import {cloudApp} from '../src/cloud/app.js';
import {TwitchProjection} from '../src/cloud/plot/twitch.js';

const database=testDatabaseUrl;
const stream={game:async()=>({id:'33214',name:'Fortnite'})};
test('streamer creates and resolves only their own PLOT market in PostgreSQL',sqlOptions,()=>withDatabase(async(docs,points)=>{
 const owner=await points.walletLogin('owner-wallet');
 await points.linkTwitch(owner.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
 const other=await points.walletLogin('other-wallet');const projection=new TwitchProjection(docs.pool,docs.namespace);
 const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'}});
 const app=cloudApp(docs,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:database,PLOT_NAMESPACE:docs.namespace,PLOT_ONCHAIN_ENABLED:'true',PLOT_ONCHAIN_TWITCH_ENABLED:'true',PLOT_TWITCH_EVENTSUB_SECRET:'streamer-test-secret-only'},plot,{stream});
 const server=app.listen(0,'127.0.0.1');
 await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const post=(path:string,token:string,body:object)=>fetch(base+path,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const input={title:'¿Gana?',options:['Sí','No'],durationSeconds:1800,intentId:randomUUID()};
  assert.equal((await post('/api/plot/manage/create',other.token,input)).status,400);
  assert.equal((await post('/api/plot/manage/create',owner.token,input)).status,400);
  assert.equal((await post('/api/streamer/activate',owner.token,{})).status,404);
  const register={broadcaster:'123',prediction:'other',outcomes:['0','1'],closesAt:'2030-01-01T00:00:00.000Z',timeoutAt:'2030-01-02T00:00:00.000Z'};
  assert.equal((await post('/api/plot/v1/markets',owner.token,register)).status,403);
  await docs.pool.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[docs.namespace,(await points.me(owner.token)).id]);
  const created=await post('/api/plot/manage/create',owner.token,input);assert.equal(created.status,201);const market=await created.json();
  assert.equal((await post('/api/plot/manage/create',owner.token,input)).status,201);
  assert.equal((await post('/api/plot/manage/create',owner.token,{...input,title:'Alterado'})).status,400);
  // Two options only, from the form and from a Twitch prediction.
  for(const options of [['Sí'],['Sí','No','Empate']])assert.equal((await post('/api/plot/manage/create',owner.token,{...input,options,intentId:randomUUID()})).status,400);
  assert.equal((await post('/api/plot/v1/markets',owner.token,{...register,outcomes:['0','1','2']})).status,403);
  const newer=await post('/api/plot/manage/create',owner.token,{...input,title:'Más nuevo',durationSeconds:30,intentId:randomUUID()});
  assert.equal(newer.status,201);const newMarket=await newer.json();
  await projection.register({wallet:'owner-wallet',twitch:{id:'123'}},{...register,prediction:'legacy'});
  await docs.pool.query("UPDATE plot_private.plot_twitch_markets SET created_at=NULL WHERE namespace=$1 AND prediction='legacy'",[docs.namespace]);
  // A market created before the two-option rule is still listed with all its options.
  await docs.pool.query(`UPDATE plot_private.plot_twitch_markets SET outcomes='["0","1","2"]'::jsonb WHERE namespace=$1 AND prediction='legacy'`,[docs.namespace]);
  // The feed lists only markets with a stored view.
  await docs.pool.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) SELECT namespace,broadcaster,prediction,'{}'::jsonb FROM plot_private.plot_twitch_markets WHERE namespace=$1`,[docs.namespace]);
  const list=await fetch(base+'/api/plot/v1/markets');
  assert.equal(list.status,200);const listed=(await list.json()).markets as {predictionId:string;options:unknown[];broadcasterLogin:string|null;broadcasterName:string|null;gameId:string|null;gameName:string|null}[];
  assert.deepEqual(listed.map(m=>m.predictionId),[newMarket.id,market.id,'legacy']);
  assert.deepEqual(listed.map(m=>m.options.length),[2,2,3]);
  // New markets store the login; the legacy row is labelled from the linked streamer account.
  assert.deepEqual(listed.map(m=>[m.broadcasterLogin,m.broadcasterName]),[['streamer','Streamer'],['streamer','Streamer'],['streamer',null]]);
  assert.deepEqual(listed.map(m=>[m.gameId,m.gameName]),[['33214','Fortnite'],['33214','Fortnite'],[null,null]]);
  // The name lives once in the catalog: a renamed category is updated for every market of that game.
  await projection.register({wallet:'owner-wallet',twitch:{id:'123'}},{...register,prediction:'renamed',game:{id:'33214',name:'Fortnite 2'}});
  const {rows:named}=await docs.pool.query('SELECT DISTINCT game.name FROM plot_private.plot_twitch_markets market JOIN plot_private.games game ON game.id=market.game_id WHERE market.namespace=$1',[docs.namespace]);
  assert.deepEqual(named,[{name:'Fortnite 2'}]);
  await docs.pool.query("DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='renamed'",[docs.namespace]);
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
  assert.equal((await post('/api/points/bet',owner.token,{})).status,404);
  await docs.pool.query('UPDATE plot_private.identity_roles SET is_streamer=false WHERE namespace=$1',[docs.namespace]);
  assert.equal((await post('/api/plot/manage/action',owner.token,{prediction:newMarket.id,action:'lock',requestId:randomUUID()})).status,400);
  const profile=await fetch(base+'/api/points/me',{headers:{authorization:`Bearer ${owner.token}`}});
  assert.deepEqual((await profile.json()).streamerChannels,[]);
 }finally{
  await new Promise<void>(r=>server.close(()=>r()));
 }
}));

test('creating and closing a market sends the chain operation within the request, without the worker',sqlOptions,()=>withDatabase(async(docs,points)=>{
 const owner=await points.walletLogin('owner-wallet');
 await points.linkTwitch(owner.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
 await docs.pool.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[docs.namespace,(await points.me(owner.token)).id]);
 const sent:string[]=[];let created=false,phase:'open'|'locked'='open';
 const plot=fixtureProvider({lifecycle:{exists:async()=>created,create:async()=>{sent.push('create');created=true;return 'sig-create';},read:async()=>({phase,pool:10n}),lock:async()=>{sent.push('lock');phase='locked';return 'sig-lock';},resolve:async()=>{sent.push('resolve');},cancel:async()=>{sent.push('cancel');}}});
 const app=cloudApp(docs,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:database,PLOT_NAMESPACE:docs.namespace,PLOT_ONCHAIN_ENABLED:'true',PLOT_ONCHAIN_TWITCH_ENABLED:'true',PLOT_TWITCH_EVENTSUB_SECRET:'streamer-test-secret-only'},plot,{stream});
 const server=app.listen(0,'127.0.0.1');
 await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const post=(path:string,body:object)=>fetch(base+path,{method:'POST',headers:{authorization:`Bearer ${owner.token}`,'content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const create=await post('/api/plot/manage/create',{title:'¿Gana?',options:['Sí','No'],durationSeconds:600,intentId:randomUUID()});
  assert.equal(create.status,201);const market=await create.json();
  assert.equal(market.chain,'submitted');assert.deepEqual(sent,['create']);
  const lock=await post('/api/plot/manage/action',{prediction:market.id,action:'lock',requestId:randomUUID()});
  assert.equal(lock.status,200);assert.equal((await lock.json()).chain,'submitted');assert.deepEqual(sent,['create','lock']);
  // Picking the winner before the close time is recorded; the program only resolves once the betting window ends.
  const resolve=await post('/api/plot/manage/action',{prediction:market.id,action:'resolve',winner:'0',requestId:randomUUID()});
  assert.equal((await resolve.json()).chain,'waiting');assert.deepEqual(sent,['create','lock']);
  const {rows}=await docs.pool.query('SELECT operation,signature FROM plot_private.plot_chain_commands WHERE namespace=$1 ORDER BY operation',[docs.namespace]);
  assert.deepEqual(rows,[{operation:'create',signature:'sig-create'},{operation:'lock',signature:'sig-lock'}]);
 }finally{
  await new Promise<void>(r=>server.close(()=>r()));
 }
}));

test('a failing chain still records the streamer action and leaves it to the worker',sqlOptions,()=>withDatabase(async(docs,points)=>{
 const owner=await points.walletLogin('owner-wallet');
 await points.linkTwitch(owner.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
 await docs.pool.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[docs.namespace,(await points.me(owner.token)).id]);
 const plot=fixtureProvider({lifecycle:{exists:async()=>{throw new Error('RPC down');},create:async()=>'sig',read:async()=>({phase:'open' as const}),lock:async()=>{},resolve:async()=>{},cancel:async()=>{}}});
 const app=cloudApp(docs,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:database,PLOT_NAMESPACE:docs.namespace,PLOT_ONCHAIN_ENABLED:'true',PLOT_ONCHAIN_TWITCH_ENABLED:'true',PLOT_TWITCH_EVENTSUB_SECRET:'streamer-test-secret-only'},plot,{stream});
 const server=app.listen(0,'127.0.0.1');
 await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 try{
  const create=await fetch(base+'/api/plot/manage/create',{method:'POST',headers:{authorization:`Bearer ${owner.token}`,'content-type':'application/json'},body:JSON.stringify({title:'¿Gana?',options:['Sí','No'],durationSeconds:600,intentId:randomUUID()})});
  assert.equal(create.status,201);assert.equal((await create.json()).chain,'waiting');
  const {rows}=await docs.pool.query('SELECT count(*)::int n FROM plot_private.plot_twitch_markets WHERE namespace=$1',[docs.namespace]);assert.equal(rows[0].n,1);
 }finally{
  await new Promise<void>(r=>server.close(()=>r()));
 }
}));
