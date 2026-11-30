import {grantStreamer} from './fixtures/streamer-role.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {importPlotDevDirectory} from '../src/cloud/import-plot-dev.js';
import {Documents} from '../src/cloud/documents.js';
import {cloudApp} from '../src/cloud/app.js';
import {Points} from '../src/points.js';

const database=process.env.PLOT_STAGING_DATABASE_URL??process.env.PLOT_PG_TEST_URL;
const sha256=(v:string)=>createHash('sha256').update(v).digest('hex');

test('importPlotDevDirectory validates dry-run, backfills active streamer and rejects broken sessions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'plot-import-dry-'));
 try{
  const token1='session-token-1',token2='session-token-2';
  const pointsState={
   version:1,
   accounts:{
    acc1:{id:'acc1',name:'Streamer',tokenHash:sha256(token1),twitch:{id:'998877',login:'ram4_streamer',displayName:'Ram4',linkedAt:'2026-11-28T00:00:00.000Z'},balance:10000,createdAt:'2026-11-28T00:00:00.000Z'},
    acc2:{id:'acc2',name:'Viewer',tokenHash:sha256(token2),wallet:'11111111111111111111111111111111',balance:9500,createdAt:'2026-11-28T00:00:00.000Z'},
   },
   markets:{},
   bets:[],
   receipts:{},
   ledger:[{id:'l1',accountId:'acc1',kind:'welcome',delta:10000,balance:10000,createdAt:'2026-11-28T00:00:00.000Z'}],
   channels:['ram4_streamer','other_channel'],
   sessions:{[sha256(token1)]:'acc1',[sha256(token2)]:'acc2'},
   streamers:{ram4_streamer:{channel:'ram4_streamer',wallet:'',twitchId:'998877',assignedAt:'2026-11-28T00:00:00.000Z'}},
  };
  await writeFile(join(dir,'points.json'),JSON.stringify(pointsState));
  await writeFile(join(dir,'waitlist.json'),JSON.stringify([{email:'User@Example.com',createdAt:'2026-11-28T00:00:00.000Z'}]));

  const summary=await importPlotDevDirectory({directory:dir,apply:false,namespace:'test-dry'});
  assert.equal(summary.dryRun,true);
  assert.equal(summary.accounts,2);
  assert.equal(summary.totalPointsBalance,19500);
  assert.equal(summary.sessions,2);
  assert.equal(summary.channels,2);
  assert.equal(summary.streamers,1);
  assert.equal(summary.backfilledActivatedStreamers,1);
  assert.deepEqual(summary.optionalDocuments,['waitlist']);

  // Corrupt session target must fail validation.
  const broken={...pointsState,sessions:{[sha256('orphan')]:'missing'}};
  await writeFile(join(dir,'points.json'),JSON.stringify(broken));
  await assert.rejects(()=>importPlotDevDirectory({directory:dir,apply:false,namespace:'test-dry'}),/missing account/);
 }finally{
  await rm(dir,{recursive:true,force:true});
 }
});

test('Supabase cloud parity: atomic plot-dev import, multi-origin ALLOWED_ORIGINS + www redirect, and streamer market creation/settlement', {skip:!database}, async()=>{
 const dir=await mkdtemp(join(tmpdir(),'plot-import-pg-'));
 const namespace=`test-supabase-${randomUUID()}`;
 const ownerToken='owner-live-session-token';
 const viewerToken='viewer-live-session-token';
 const docs=new Documents(database!,namespace,{directUrl:database});
 try{
  const pointsState={
   version:1,
   accounts:{
    acc_owner:{id:'acc_owner',name:'Ram4',tokenHash:sha256(ownerToken),twitch:{id:'777001',login:'ram4live',displayName:'Ram4Live',linkedAt:'2026-11-28T00:00:00.000Z'},balance:10000,createdAt:'2026-11-28T00:00:00.000Z'},
    acc_viewer:{id:'acc_viewer',name:'Viewer1',tokenHash:sha256(viewerToken),wallet:'11111111111111111111111111111111',balance:10000,createdAt:'2026-11-28T00:00:00.000Z'},
   },
   markets:{},
   bets:[],
   receipts:{},
   ledger:[
    {id:'l1',accountId:'acc_owner',kind:'welcome',delta:10000,balance:10000,createdAt:'2026-11-28T00:00:00.000Z'},
    {id:'l2',accountId:'acc_viewer',kind:'welcome',delta:10000,balance:10000,createdAt:'2026-11-28T00:00:00.000Z'},
   ],
   channels:['ram4live'],
   sessions:{[sha256(ownerToken)]:'acc_owner',[sha256(viewerToken)]:'acc_viewer'},
   streamers:{ram4live:{channel:'ram4live',wallet:'',twitchId:'777001',assignedAt:'2026-11-28T00:00:00.000Z'}},
  };
  await writeFile(join(dir,'points.json'),JSON.stringify(pointsState));
  await writeFile(join(dir,'twitch-bot-auth.json'),JSON.stringify({bot:{id:'111',login:'plotfun',clientId:'cid',authorizedAt:1700000000000}}));

  const imported=await importPlotDevDirectory({directory:dir,apply:true,databaseUrl:database,directDatabaseUrl:database,namespace});
  assert.equal(imported.dryRun,false);
  assert.equal(imported.alreadyImported,false);
  assert.equal(imported.accounts,2);

  // Idempotent retry with identical snapshot succeeds without duplicating state.
  const retry=await importPlotDevDirectory({directory:dir,apply:true,databaseUrl:database,directDatabaseUrl:database,namespace});
  assert.equal(retry.alreadyImported,true);

  // Verify RLS is enabled on plot_private.documents by 006-supabase-hardening.sql.
  const rls=await docs.pool.query("SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='plot_private' AND c.relname='documents'");
  assert.equal(rls.rows[0]?.relrowsecurity,true);

  const env={
   AUTH_ORIGIN:'https://plot.cash',
   ALLOWED_ORIGINS:'https://plot.cash,https://plot.ram4.dev',
   DATABASE_URL:database,
   DIRECT_DATABASE_URL:database,
   PLOT_NAMESPACE:namespace,
   POINTS_PAYMENTS_ENABLED:'true',
   PLOT_SERVE_WEB:'true',
   GOOGLE_CLIENT_ID:'google-test-client-id',
  };
  const app=cloudApp(docs,env);
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(r=>server.once('listening',r));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try{
   // 1. Both plot.cash and plot.ram4.dev are accepted as first-class origins; www.plot.cash 301-redirects.
   const wwwRedirect=await fetch(`${base}/app`,{headers:{'x-forwarded-host':'www.plot.cash'},redirect:'manual'});
   assert.equal(wwwRedirect.status,301);
   assert.equal(wwwRedirect.headers.get('location'),'https://plot.cash/app');

   const ram4Config=await fetch(`${base}/api/auth/config`,{headers:{origin:'https://plot.ram4.dev'}});
   assert.equal(ram4Config.status,200);
   assert.equal(ram4Config.headers.get('access-control-allow-origin'),'https://plot.ram4.dev');
   assert.equal((await ram4Config.json()).origin,'https://plot.ram4.dev');

   const cashChallenge=await fetch(`${base}/api/auth/challenge`,{
    method:'POST',
    headers:{'content-type':'application/json',origin:'https://plot.cash'},
    body:JSON.stringify({address:'11111111111111111111111111111111'}),
   }).then(r=>r.json());
   assert.ok(cashChallenge.message.startsWith('plot.cash wants'));

   // Google OIDC endpoints are mounted and respect ALLOWED_ORIGINS.
   const googleCfg=await fetch(`${base}/api/google/config`,{headers:{origin:'https://plot.ram4.dev'}}).then(r=>r.json());
   assert.equal(googleCfg.configured,true);
   const googleStart=await fetch(`${base}/api/google/start`,{method:'POST',headers:{origin:'https://plot.ram4.dev'}});
   assert.equal(googleStart.status,200);
   const googleUrl=new URL((await googleStart.json()).url);
   assert.equal(googleUrl.searchParams.get('redirect_uri'),'https://plot.ram4.dev/auth/google/callback');

   // Static web serving (/s/twitch/:login -> /app?channel=...) works when PLOT_SERVE_WEB=true.
   const channelShare=await fetch(`${base}/s/twitch/Ram4Live`,{redirect:'manual'});
   assert.equal(channelShare.status,302);
   assert.equal(channelShare.headers.get('location'),'/app?channel=ram4live#markets');

   // Imported sessions work immediately. Grant the operator-managed role before creating a market.
   const importedPoints=new Points('',docs);await importedPoints.load();
   assert.deepEqual(importedPoints.me(ownerToken).streamerChannels,[]);
   await grantStreamer(importedPoints,ownerToken,docs);
   const createRes=await fetch(`${base}/api/streamer/markets`,{
    method:'POST',
    headers:{'content-type':'application/json',authorization:`Bearer ${ownerToken}`,origin:'https://plot.ram4.dev'},
    body:JSON.stringify({channelLogin:'ram4live',title:'¿Gana esta partida?',options:['Sí','No'],durationSeconds:120,intentId:'intent-create-001'}),
   });
   assert.equal(createRes.status,201);
   const created=await createRes.json() as {key:string};
   assert.ok(created.key.startsWith('plot:ram4live:'));

   // Viewer places a points bet; streamer locks, previews, and resolves.
   const betRes=await fetch(`${base}/api/points/bet`,{
    method:'POST',
    headers:{'content-type':'application/json',authorization:`Bearer ${viewerToken}`,origin:'https://plot.cash'},
    body:JSON.stringify({key:created.key,outcomeId:'1',amount:500,requestId:randomUUID()}),
   });
   assert.equal(betRes.status,200);

   const lockRes=await fetch(`${base}/api/streamer/action`,{
    method:'POST',
    headers:{'content-type':'application/json',authorization:`Bearer ${ownerToken}`,origin:'https://plot.ram4.dev'},
    body:JSON.stringify({key:created.key,action:'lock',requestId:randomUUID()}),
   });
   assert.equal(lockRes.status,200);

   const previewRes=await fetch(`${base}/api/streamer/preview`,{
    method:'POST',
    headers:{'content-type':'application/json',authorization:`Bearer ${ownerToken}`,origin:'https://plot.ram4.dev'},
    body:JSON.stringify({key:created.key,winnerId:'1'}),
   });
   assert.equal(previewRes.status,200);

   const resolveRes=await fetch(`${base}/api/streamer/action`,{
    method:'POST',
    headers:{'content-type':'application/json',authorization:`Bearer ${ownerToken}`,origin:'https://plot.ram4.dev'},
    body:JSON.stringify({key:created.key,action:'resolve',winnerId:'1',requestId:randomUUID()}),
   });
   assert.equal(resolveRes.status,200);

   const verifyPoints=new Points('',docs);await verifyPoints.load();
   assert.equal(verifyPoints.me(viewerToken).claimable,480);
  }finally{
   app.locals.liveMarkets.close();
   await new Promise<void>(r=>server.close(()=>r()));
  }
 }finally{
  for(const table of ['documents','leases','request_limits','account_roles'])await docs.pool.query(`DELETE FROM plot_private.${table} WHERE namespace=$1`,[namespace]).catch(()=>{});
  await docs.close();
  await rm(dir,{recursive:true,force:true});
 }
});
