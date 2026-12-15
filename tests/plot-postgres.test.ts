import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {Database} from '../src/cloud/database.js';
import {testDatabaseUrl} from './fixtures/database.js';
import {PostgresMockPaymentProvider} from '../src/cloud/plot/payment.js';
import {PaymentReconciler} from '../src/cloud/plot/reconcile.js';
import {TwitchProjection} from '../src/cloud/plot/twitch.js';
import type {CreditReceipt,PlotChain} from '../src/cloud/plot/chain.js';
const url=testDatabaseUrl;
test('Postgres mock survives restart and duplicate reconciliation credits once', {skip:!url},async()=>{
 const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  let receipt:CreditReceipt|null=null,submissions=0;
  const chain:PlotChain={async findPaymentReceipt(){return receipt;},async submitCredit(input){submissions++;receipt={...input,signature:null,finalized:true};return 'test-signature';}};
  let provider=new PostgresMockPaymentProvider(d.pool,d.namespace);let service=new PaymentReconciler(d.pool,d.namespace,provider,chain,true);
  await service.create({id:'purchase',wallet:'wallet',amount:'600'});await provider.confirm('purchase','wallet');
  provider=new PostgresMockPaymentProvider(d.pool,d.namespace);service=new PaymentReconciler(d.pool,d.namespace,provider,chain,true);
  await Promise.all([service.reconcile('purchase'),service.reconcile('purchase')]);await service.reconcile('purchase');
  assert.equal(submissions,1);assert.equal((await provider.getOrder('purchase'))?.status,'paid');
  const stored=await d.pool.query('SELECT signature FROM plot_private.plot_payment_orders WHERE namespace=$1 AND id=$2',[d.namespace,'purchase']);assert.equal(stored.rows[0].signature,'test-signature');
  await assert.rejects(service.create({id:'purchase',wallet:'other',amount:'600'}));
 }finally{await d.pool.query('DELETE FROM plot_private.plot_mock_payments WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_payment_orders WHERE namespace=$1',[d.namespace]);await d.close();}
});
test('market registration keeps the streamer login and display name and keeps its original provider on retry', {skip:!url},async()=>{
 const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace),input={broadcaster:'238990532',prediction:'p',outcomes:['yes','no'],closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'};
  await p.register({wallet:'w',twitch:{id:'238990532',login:'Ram4Dev',displayName:'Ram4Dev'}},input);
  const byte = new TwitchProjection(d.pool,d.namespace,'byte-devnet');
  await byte.register({wallet:'w',twitch:{id:'238990532'}},input);
  await byte.register({wallet:'w',twitch:{id:'238990532'}},{...input,prediction:'q'});
  const {rows}=await d.pool.query('SELECT broadcaster_login,broadcaster_name,provider_id FROM plot_private.plot_twitch_markets WHERE namespace=$1 ORDER BY prediction',[d.namespace]);
  assert.deepEqual(rows[0],{broadcaster_login:'ram4dev',broadcaster_name:'Ram4Dev',provider_id:'solana-devnet'});
  assert.equal(rows[1].provider_id,'byte-devnet');
 }finally{await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});
test('Twitch rejects unverified broadcaster and deduplicates late events', {skip:!url},async()=>{
 const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace),input={broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'};
  await assert.rejects(p.register({wallet:'w',twitch:{id:'other'}},input));await p.register({wallet:'w',twitch:{id:'b'}},input);
  const end={id:'end',broadcaster:'b',prediction:'p',kind:'resolve' as const,winner:'yes',source:'helix' as const};
  await p.ingest(end);await p.ingest(end);await p.ingest({...end,id:'lock',kind:'lock',winner:undefined});
  const {rows}=await d.pool.query('SELECT phase,winner FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);assert.deepEqual(rows[0],{phase:'resolved',winner:'yes'});
  await assert.rejects(p.ingest({...end,winner:'no'}));
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});



test('worker locks before resolving and cancels on timeout with Twitch offline', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,runTwitchCycle}=await import('../src/cloud/plot/twitch.js');
 const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace),input={broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'};
  await p.register({wallet:'w',twitch:{id:'b'}},input);await p.ingest({id:'end',broadcaster:'b',prediction:'p',kind:'resolve',winner:'yes',source:'helix'});
  let phase:'open'|'locked'|'resolved'|'canceled'='open';const actions:string[]=[];
  const chain={async read(){return {phase};},async lock(){actions.push('lock');phase='locked';},async resolve(){actions.push('resolve');phase='resolved';},async cancel(){actions.push('cancel');phase='canceled';}};
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.deepEqual(actions,['lock','resolve']);
  phase='open';await assert.rejects(runTwitchCycle({async poll(){throw new Error('offline');}},p,d.pool,d.namespace,chain));assert.equal(phase,'open'); // Ambiguous prior lock is never re-sent.
  phase='open';await reconcileTwitchMarkets(d.pool,d.namespace,chain,Date.parse('2100-01-01'));assert.equal(phase,'canceled');
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('worker cancels a market that closed without bets instead of waiting for the timeout', {skip:!url},async()=>{
 const {reconcileTwitchMarkets}=await import('../src/cloud/plot/twitch.js');
 const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);
  await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'empty',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'staked',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  const phases:Record<string,'open'|'locked'|'resolved'|'canceled'>={empty:'locked',staked:'locked'},actions:string[]=[];
  const chain={async read(_b:string,prediction:string){return {phase:phases[prediction],pool:prediction==='empty'?0n:100n};},async lock(){},async resolve(){},async cancel(_b:string,prediction:string){actions.push(prediction);phases[prediction]='canceled';}};
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.deepEqual(actions,['empty']); // A staked market still waits for its result.
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);
  const {rows}=await d.pool.query('SELECT prediction,phase FROM plot_private.plot_twitch_markets WHERE namespace=$1 ORDER BY prediction',[d.namespace]);
  assert.deepEqual(rows,[{prediction:'empty',phase:'canceled'},{prediction:'staked',phase:'open'}]);
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});



test('Helix requires scoped broadcaster token and preserves labels without treating Twitch points as PLOT', {skip:!url},async()=>{
 const {HelixPredictionSource}=await import('../src/cloud/plot/twitch-adapter.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'});
  const request:typeof fetch=async input=>String(input).includes('/validate')?Response.json({client_id:'client',user_id:'b',scopes:['channel:read:predictions']}):Response.json({data:[{id:'p',broadcaster_id:'b',status:'RESOLVED',title:'Match',outcomes:[{id:'yes',title:'Sí',channel_points:999},{id:'no',title:'No'}],winning_outcome_id:'yes'}]});
  const source=new HelixPredictionSource(d.pool,d.namespace,'client','fixture-token',request),events=await source.poll();assert.equal(events[0].winner,'yes');await p.ingest(events[0]);
  const {rows}=await d.pool.query('SELECT title,outcome_labels FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);assert.deepEqual(rows[0],{title:'Match',outcome_labels:{yes:'Sí',no:'No'}});
  await assert.rejects(new HelixPredictionSource(d.pool,d.namespace,'other','fixture-token',request).poll());
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});



test('chain worker persists ambiguous command and does not retransmit after restart', {skip:!url},async()=>{
 const {reconcileTwitchMarkets}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  let attempts=0;const chain={async read(){return {phase:'open' as const};},async lock(){attempts++;throw new Error('ambiguous');},async resolve(){},async cancel(){}};
  await assert.rejects(reconcileTwitchMarkets(d.pool,d.namespace,chain));await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(attempts,1);
  const rows=await d.pool.query('SELECT operation,signature FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);assert.deepEqual(rows.rows,[{operation:'lock',signature:null}]);
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('API and worker advancing the same market send the operation once, and settled markets are not read again', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,advanceTwitchMarket}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2099-01-01T00:00:00Z',timeoutAt:'2099-01-02T00:00:00Z'});
  await p.ingest({id:'close',broadcaster:'b',prediction:'p',kind:'lock',source:'streamer'});
  let phase:'open'|'locked'|'resolved'|'canceled'='open',locks=0,reads=0;
  const chain={async read(){reads++;return {phase};},async lock(){locks++;await new Promise(r=>setTimeout(r,50));phase='locked';return 'sig-lock';},async resolve(){},async cancel(){}};
  await Promise.all([advanceTwitchMarket(d.pool,d.namespace,chain,'b','p'),reconcileTwitchMarkets(d.pool,d.namespace,chain),advanceTwitchMarket(d.pool,d.namespace,chain,'b','p')]);
  assert.equal(locks,1);
  const {rows}=await d.pool.query('SELECT operation,signature FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);assert.deepEqual(rows,[{operation:'lock',signature:'sig-lock'}]);
  phase='canceled';await reconcileTwitchMarkets(d.pool,d.namespace,chain);reads=0;
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(reads,0);
  assert.equal(await advanceTwitchMarket(d.pool,d.namespace,chain,'b','p'),'settled');assert.equal(reads,0);
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a command is sent again only with evidence that it can no longer land', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,STALE_COMMAND_SECONDS}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  let locks=0,landed=false;const chain={async read(){return {phase:'open' as const,pool:5n};},async lock(){locks++;return `sig-${locks}`;},async landed(){return landed;},async resolve(){},async cancel(){}};
  const age=(sql:string)=>d.pool.query(`UPDATE plot_private.plot_chain_commands SET ${sql} WHERE namespace=$1`,[d.namespace]);
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(locks,1); // Recent send: still ambiguous.
  await age(`sent_at=now()-interval '${STALE_COMMAND_SECONDS+1} seconds'`);landed=true;
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(locks,1); // Its signature executed: never resent.
  landed=false;await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(locks,2); // Expired and never executed: dropped, send again.
  await age(`sent_at=NULL,signature=NULL,submitted_at=now()-interval '1 day'`);
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(locks,3); // A crash before sent_at was stamped is reclaimed once stale.
  await age(`sent_at=NULL,signature=NULL,submitted_at=now()`);
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(locks,3); // A fresh unsent reservation stays held.
  const {rows}=await d.pool.query('SELECT signature FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);assert.deepEqual(rows,[{signature:null}]);
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a cancel command left unsent by a crash is retried after it goes stale and the market ends canceled', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,STALE_COMMAND_SECONDS}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2021-01-01T00:00:00Z'});
  await d.pool.query("INSERT INTO plot_private.plot_chain_commands(namespace,broadcaster,prediction,operation,decision,signature,sent_at,submitted_at) VALUES($1,'b','p','cancel','cancel',NULL,NULL,now()-interval '1 second')",[d.namespace]);
  let phase:'open'|'canceled'='open',cancels=0;
  const chain={async read(){return {phase,pool:5n};},async lock(){},async resolve(){},async cancel(){cancels++;phase='canceled';}};
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(cancels,0,'a fresh unsent cancel stays reserved');
  await d.pool.query(`UPDATE plot_private.plot_chain_commands SET submitted_at=now()-interval '${STALE_COMMAND_SECONDS+1} seconds' WHERE namespace=$1`,[d.namespace]);
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(cancels,1,'a stale unsent cancel is sent');
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);
  const {rows}=await d.pool.query("SELECT phase,chain_settled_at,source,winner FROM plot_private.plot_twitch_markets WHERE namespace=$1",[d.namespace]);
  assert.equal(rows[0].phase,'canceled');assert.ok(rows[0].chain_settled_at);assert.deepEqual({source:rows[0].source,winner:rows[0].winner},{source:'chain',winner:null});
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a create command left unsent by a crash is not reclaimed automatically', {skip:!url},async()=>{
 const {reconcileTwitchMarkets}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'});
  await d.pool.query("INSERT INTO plot_private.plot_chain_commands(namespace,broadcaster,prediction,operation,decision,signature,sent_at,submitted_at) VALUES($1,'b','p','create','create',NULL,NULL,now()-interval '1 day')",[d.namespace]);
  let creates=0;const chain={async exists(){return false;},async create(){creates++;return 'sig';},async read(){return {phase:'open' as const};},async lock(){},async resolve(){},async cancel(){}};
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(creates,0);
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a send that failed is retried after its window, without a signature to check', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,STALE_COMMAND_SECONDS}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  let locks=0;const chain={async read(){return {phase:'open' as const,pool:5n};},async lock(){locks++;if(locks===1)throw new Error('preflight failed');return 'sig';},async resolve(){},async cancel(){}};
  await assert.rejects(reconcileTwitchMarkets(d.pool,d.namespace,chain));await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(locks,1);
  await d.pool.query(`UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '${STALE_COMMAND_SECONDS+1} seconds' WHERE namespace=$1`,[d.namespace]);
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(locks,2);
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a resolve that keeps failing transiently alerts once, backs off and keeps retrying until timeout', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,RESOLVE_MAX_RETRY_SECONDS}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();
 const logged:string[]=[],original=console.error;console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
 try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  await p.ingest({id:'end',broadcaster:'b',prediction:'p',kind:'resolve',winner:'yes',source:'helix'});
  let attempts=0,cancels=0;
  const chain={async read(){return {phase:'locked' as const,pool:10n,sides:2};},async lock(){},async resolve(){attempts++;throw new Error('fetch failed: 503');},async cancel(){cancels++;}};
  const state=async()=>(await d.pool.query("SELECT resolve_attempts,extract(epoch FROM resolve_retry_at-now())::float8 AS wait FROM plot_private.plot_twitch_markets WHERE namespace=$1",[d.namespace])).rows[0];
  const due=async()=>{
   await d.pool.query("UPDATE plot_private.plot_twitch_markets SET resolve_retry_at=now()-interval '1 second' WHERE namespace=$1",[d.namespace]);
   await d.pool.query("UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds' WHERE namespace=$1",[d.namespace]);
  };
  for(let i=1;i<=8;i++){
   await assert.rejects(reconcileTwitchMarkets(d.pool,d.namespace,chain),/503/);assert.equal(attempts,i);
   const row=await state();assert.equal(row.resolve_attempts,i);assert.ok(row.wait>0);assert.ok(row.wait<=RESOLVE_MAX_RETRY_SECONDS+1,'backoff is capped');
   if(i>=5)assert.ok(row.wait>RESOLVE_MAX_RETRY_SECONDS-60,'backoff reaches the 30 min cap');
   assert.equal(logged.length,1,'the operator is alerted once');
   await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(attempts,i,'waits for the backoff');
   await due();
  }
  assert.deepEqual(JSON.parse(logged[0]),{event:'plot_resolve_failed',broadcaster:'b',prediction:'p'});
  await reconcileTwitchMarkets(d.pool,d.namespace,chain,Date.parse('2100-01-01'));assert.equal(cancels,1,'timeout still cancels and refunds');
 }finally{console.error=original;await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a resolve that recovers after transient errors resolves instead of canceling at timeout', {skip:!url},async()=>{
 const {reconcileTwitchMarkets}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();
 const logged:string[]=[],original=console.error;console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
 try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  await p.ingest({id:'end',broadcaster:'b',prediction:'p',kind:'resolve',winner:'yes',source:'helix'});
  let resolves=0,cancels=0,phase:'locked'|'resolved'='locked';
  const chain={async read(){return {phase,pool:10n,sides:2};},async lock(){},async resolve(){resolves++;if(resolves<=4)throw new Error('fetch failed: 503');phase='resolved';},async cancel(){cancels++;}};
  const due=async()=>{
   await d.pool.query("UPDATE plot_private.plot_twitch_markets SET resolve_retry_at=now()-interval '1 second' WHERE namespace=$1",[d.namespace]);
   await d.pool.query("UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds' WHERE namespace=$1",[d.namespace]);
  };
  const row=async()=>(await d.pool.query('SELECT resolve_attempts,resolve_retry_at,chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace])).rows[0];
  for(let i=1;i<=4;i++){await assert.rejects(reconcileTwitchMarkets(d.pool,d.namespace,chain),/503/);await due();}
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(resolves,5);
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);
  const state=await row();assert.ok(state.chain_settled_at,'the recovered resolve settled the market');
  await reconcileTwitchMarkets(d.pool,d.namespace,chain,Date.parse('2100-01-01'));
  assert.equal(resolves,5);assert.equal(cancels,0,'a resolved market is not canceled at timeout');
  assert.equal(logged.length,1);assert.deepEqual(JSON.parse(logged[0]),{event:'plot_resolve_failed',broadcaster:'b',prediction:'p'});
 }finally{console.error=original;await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a resolve rejected with InvalidState right after close alerts the code and retries until it succeeds', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,ResolveRejectedError}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();
 const logged:string[]=[],original=console.error;console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
 try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  await p.ingest({id:'end',broadcaster:'b',prediction:'p',kind:'resolve',winner:'yes',source:'helix'});
  let resolves=0,cancels=0,phase:'locked'|'resolved'='locked';
  const chain={async read(){return {phase,pool:10n,sides:2};},async lock(){},async resolve(){resolves++;if(resolves===1)throw new ResolveRejectedError('InvalidState','0x1776');phase='resolved';},async cancel(){cancels++;}};
  const due=async()=>{
   await d.pool.query("UPDATE plot_private.plot_twitch_markets SET resolve_retry_at=now()-interval '1 second' WHERE namespace=$1",[d.namespace]);
   await d.pool.query("UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds' WHERE namespace=$1",[d.namespace]);
  };
  await assert.rejects(reconcileTwitchMarkets(d.pool,d.namespace,chain),ResolveRejectedError);
  let state=(await d.pool.query('SELECT resolve_attempts,resolve_retry_at FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace])).rows[0];
  assert.equal(resolves,1);assert.equal(state.resolve_attempts,1);assert.ok(state.resolve_retry_at);
  assert.equal(logged.length,1);assert.deepEqual(JSON.parse(logged[0]),{event:'plot_resolve_failed',broadcaster:'b',prediction:'p',code:'0x1776'});
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(resolves,1,'waits for the backoff');
  await due();
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(resolves,2,'the chain clock catches up and the retry resolves');
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);
  state=(await d.pool.query('SELECT chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace])).rows[0];
  assert.ok(state.chain_settled_at,'the retried resolve settled the market');
  await reconcileTwitchMarkets(d.pool,d.namespace,chain,Date.parse('2100-01-01'));
  assert.equal(cancels,0,'the market is resolved instead of canceled at timeout');
  assert.equal(logged.length,1,'the operator is alerted once');
 }finally{console.error=original;await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a transient error followed by a program rejection alerts once and keeps retrying', {skip:!url},async()=>{
 const {reconcileTwitchMarkets,ResolveRejectedError}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();
 const logged:string[]=[],original=console.error;console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
 try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  await p.ingest({id:'end',broadcaster:'b',prediction:'p',kind:'resolve',winner:'yes',source:'helix'});
  let resolves=0,cancels=0,phase:'locked'|'resolved'='locked';
  const chain={async read(){return {phase,pool:10n,sides:2};},async lock(){},async resolve(){resolves++;if(resolves===1)throw new Error('fetch failed: 503');if(resolves===2)throw new ResolveRejectedError('InvalidState','0x1776');phase='resolved';},async cancel(){cancels++;}};
  const due=async()=>{
   await d.pool.query("UPDATE plot_private.plot_twitch_markets SET resolve_retry_at=now()-interval '1 second' WHERE namespace=$1",[d.namespace]);
   await d.pool.query("UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds' WHERE namespace=$1",[d.namespace]);
  };
  await assert.rejects(reconcileTwitchMarkets(d.pool,d.namespace,chain),/503/);
  await due();
  await assert.rejects(reconcileTwitchMarkets(d.pool,d.namespace,chain),ResolveRejectedError);
  let state=(await d.pool.query('SELECT resolve_attempts,resolve_retry_at FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace])).rows[0];
  assert.equal(resolves,2);assert.equal(state.resolve_attempts,2);assert.ok(state.resolve_retry_at);
  assert.equal(logged.length,1);assert.deepEqual(JSON.parse(logged[0]),{event:'plot_resolve_failed',broadcaster:'b',prediction:'p'});
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(resolves,2,'waits for the backoff');
  await due();
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(resolves,3,'a program rejection is retried like any other failure');
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);
  state=(await d.pool.query('SELECT chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace])).rows[0];
  assert.ok(state.chain_settled_at);
  await reconcileTwitchMarkets(d.pool,d.namespace,chain,Date.parse('2100-01-01'));
  assert.equal(cancels,0);assert.equal(logged.length,1);
 }finally{console.error=original;await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('a market that was never created and is past its close stops being checked', {skip:!url},async()=>{
 const {reconcileTwitchMarkets}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  let checks=0;const chain={async exists(){checks++;return false;},async create(){throw new Error('too late');},async read(){return {phase:'open' as const};},async lock(){},async resolve(){},async cancel(){}};
  await reconcileTwitchMarkets(d.pool,d.namespace,chain);await reconcileTwitchMarkets(d.pool,d.namespace,chain);assert.equal(checks,1);
 }finally{await d.pool.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[d.namespace]);await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});

test('finished markets are paid until nothing is owed, and one that fails does not hold back the others', {skip:!url},async()=>{
 const {payFinishedMarkets}=await import('../src/cloud/plot/twitch.js');const d=new Database(url!,`plot_test_${randomUUID()}`);await d.migrate();try{
  const p=new TwitchProjection(d.pool,d.namespace);
  for(const prediction of ['bad','good','live'])await p.register({wallet:'w',twitch:{id:'b'}},{broadcaster:'b',prediction,outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-01T00:00:00Z'});
  await d.pool.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now() WHERE namespace=$1 AND prediction<>'live'",[d.namespace]);
  const owed:Record<string,number>={good:2},calls:string[]=[];
  const chain={async read(){return {phase:'resolved' as const};},async lock(){},async resolve(){},async cancel(){},async payOut(_b:string,prediction:string,{single}:{single:boolean}){
   calls.push(`${prediction}:${single}`);if(prediction==='bad')throw new Error('RPC down');const count=owed[prediction];owed[prediction]=0;return count;
  }};
  const run=()=>payFinishedMarkets(d.pool,d.namespace,chain),due=()=>d.pool.query('UPDATE plot_private.plot_twitch_markets SET payouts_retry_at=now() WHERE namespace=$1',[d.namespace]);
  await assert.rejects(run(),/RPC down/);assert.deepEqual(calls.sort(),['bad:false','good:false']);
  calls.length=0;await run();assert.deepEqual(calls,[],'waits before trying again');
  await due();await assert.rejects(run());assert.deepEqual(calls.sort(),['bad:true','good:true']);
  calls.length=0;await due();await assert.rejects(run());assert.deepEqual(calls,['bad:true'],'a paid market is never read again');
  const {rows}=await d.pool.query("SELECT prediction,payouts_attempts AS attempts,payouts_settled_at IS NOT NULL AS paid FROM plot_private.plot_twitch_markets WHERE namespace=$1 ORDER BY prediction",[d.namespace]);
  assert.deepEqual(rows,[{prediction:'bad',attempts:3,paid:false},{prediction:'good',attempts:1,paid:true},{prediction:'live',attempts:0,paid:false}]);
  calls.length=0;await due();await payFinishedMarkets(d.pool,d.namespace,chain,async()=>false);assert.deepEqual(calls,[],'stops when the lease is lost');
 }finally{await d.pool.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[d.namespace]);await d.close();}
});
