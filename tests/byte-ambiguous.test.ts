import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Database} from '../src/cloud/database.js';
import {reconcileTwitchMarket} from '../src/cloud/plot/twitch.js';
import {associateByteMarket,declareByteMarketAbsent,type ByteAmbiguousDeps} from '../src/markets/byte/ambiguous.js';
import {byteLifecycle,type ByteLifecycleDeps} from '../src/markets/byte/lifecycle.js';
import {BytePartnerClient} from '../src/markets/byte/partner-client.js';
import {main} from '../scripts/byte-ambiguous.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';

type Setup=Parameters<typeof byteFixture>[0];

async function harness(database:Database,initial:Setup={}){
  const fixture=byteFixture(initial);
  const clock={now:Date.now()};
  const partner=new BytePartnerClient({key:fixture.key,fetch:fixture.fetch,now:()=>clock.now});
  const connection=fixture.connection as unknown as ByteLifecycleDeps['connection'];
  const alerts:string[]=[];
  const lifecycle=byteLifecycle({database,partner,connection,alert:event=>{alerts.push(event);},now:()=>clock.now});
  const deps:ByteAmbiguousDeps={database,partner,connection};
  const key=(prediction:string)=>[database.namespace,'b1',prediction];
  const insert=async(prediction:string)=>{
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,$2,$3,'streamer-wallet','["o1","o2"]',$4,$5,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,
    [...key(prediction),new Date(clock.now+600_000),new Date(clock.now+4_200_000)]);
  };
  const row=async(prediction:string)=>(await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',key(prediction))).rows[0];
  const cycle=async(prediction:string)=>reconcileTwitchMarket(database.pool,database.namespace,lifecycle,await row(prediction) as Parameters<typeof reconcileTwitchMarket>[3],clock.now);
  const signature=async(prediction:string)=>(await database.query<{signature:string|null}>("SELECT signature FROM plot_private.plot_chain_commands WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation='create'",key(prediction))).rows[0]?.signature;
  const age=async(prediction:string)=>{await database.query(`UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3`,key(prediction));};
  const posts=()=>fixture.state.calls.filter(call=>call==='POST /api/partner/markets').length;
  /** An ambiguous create: Byte made the market but the response was lost. Returns that pm. */
  const ambiguous=async(prediction:string)=>{
    // Lost twice: the immediate resend with the same key gets no answer either.
    fixture.state.failNext={create:'timeout-always'};
    await insert(prediction);
    assert.equal(await cycle(prediction),'submitted');
    fixture.state.failNext={};
    assert.match(await signature(prediction)??'',/^ambiguous:/);
    return fixture.state.markets.at(-1)!.id;
  };
  /** Another market on Byte, outside Plot's lifecycle. */
  const extra=async(o:{options?:[string,string];failure?:'wrong-currency'|'wrong-owner'}={})=>{
    if(o.failure)fixture.state.failNext={create:o.failure};
    const market=await partner.create({title:'Other',options:o.options??['Win','Lose'],windowSecs:600,currency:'usdc'},{idempotencyKey:`extra-${fixture.state.markets.length}`});
    return market.id;
  };
  return {fixture,clock,partner,connection,deps,alerts,insert,row,cycle,signature,age,posts,ambiguous,extra};
}

const rejectsWith=(pattern:RegExp)=>(error:unknown)=>error instanceof Error&&pattern.test(error.message);

test('associate rejects anything but a verified USDC pm for an ambiguous create',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const pm=await h.ambiguous('lost');
  const who={broadcaster:'b1',prediction:'lost'};

  // A linked create is not ambiguous, and neither is a market without a create command.
  await h.insert('linked');
  assert.equal(await h.cycle('linked'),'submitted');
  const linked=(await h.row('linked')).provider_market_id as string;
  await assert.rejects(associateByteMarket(h.deps,{broadcaster:'b1',prediction:'linked',pm}),rejectsWith(/ambiguous/i));
  await h.insert('fresh');
  await assert.rejects(associateByteMarket(h.deps,{broadcaster:'b1',prediction:'fresh',pm}),rejectsWith(/ambiguous/i));

  for(const bad of ['xyz','pm_','pm_bad!id',`pm_${'a'.repeat(65)}`])
    await assert.rejects(associateByteMarket(h.deps,{...who,pm:bad}),rejectsWith(/pm/));
  await assert.rejects(associateByteMarket(h.deps,{...who,pm:await h.extra({failure:'wrong-currency'})}),rejectsWith(/currency/));
  await assert.rejects(associateByteMarket(h.deps,{...who,pm:await h.extra({options:['Lose','Win']})}),rejectsWith(/options/));
  await assert.rejects(associateByteMarket(h.deps,{...who,pm:await h.extra({failure:'wrong-owner'})}),rejectsWith(/market account/));
  await assert.rejects(associateByteMarket(h.deps,{...who,pm:linked}),rejectsWith(/^pm already linked$/));

  assert.equal((await h.row('lost')).provider_market_id,null);
  assert.match(await h.signature('lost')??'',/^ambiguous:/);
  assert.equal(h.posts(),6,'associate never creates on Byte');
}));

test('an accepted pm is stored and the next cycle reads the market',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const pm=await h.ambiguous('lost');
  await associateByteMarket(h.deps,{broadcaster:'b1',prediction:'lost',pm});
  assert.equal((await h.row('lost')).provider_market_id,pm);
  assert.equal(await h.signature('lost'),pm);
  const before=h.fixture.state.calls.length;
  h.clock.now+=4_000; // past the 3 s market cache filled by associate
  assert.equal(await h.cycle('lost'),'waiting');
  assert.deepEqual(h.fixture.state.calls.slice(before),[`GET /api/partner/markets/${pm}`]);
  assert.equal(h.posts(),2);
}));

test('absent clears the marker for exactly one resend, which can be marked again',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{failNext:{create:'500-always'}});
  await h.insert('gone');
  assert.equal(await h.cycle('gone'),'submitted');
  h.fixture.state.failNext={};
  assert.match(await h.signature('gone')??'',/^ambiguous:/);
  assert.equal(h.fixture.state.markets.length,0,'Byte never created it');

  await declareByteMarketAbsent(database,{broadcaster:'b1',prediction:'gone'});
  assert.equal(await h.signature('gone'),undefined);
  h.fixture.state.failNext={create:'timeout-always'};
  assert.equal(await h.cycle('gone'),'submitted');
  h.fixture.state.failNext={};
  assert.equal(h.posts(),4);
  assert.match(await h.signature('gone')??'',/^ambiguous:/,'ambiguous again');
  await h.age('gone');
  assert.equal(await h.cycle('gone'),'waiting');
  assert.equal(h.posts(),4,'no resend on its own');

  await declareByteMarketAbsent(database,{broadcaster:'b1',prediction:'gone'});
  assert.equal(await h.cycle('gone'),'submitted');
  assert.equal(await h.cycle('gone'),'waiting');
  assert.equal(h.posts(),5,'one POST per absent');
  const pm=h.fixture.state.markets[0].id;
  assert.equal(h.fixture.state.markets.length,1,'same idempotency key');
  assert.equal((await h.row('gone')).provider_market_id,pm);

  await assert.rejects(declareByteMarketAbsent(database,{broadcaster:'b1',prediction:'gone'}),rejectsWith(/ambiguous/i));
}));

test('the CLI prints the result and never the key',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const pm=await h.ambiguous('lost');
  await h.ambiguous('gone');
  const env={AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl,PLOT_NAMESPACE:database.namespace,PLOT_BYTE_API_KEY:h.fixture.key};
  const deps={fetch:h.fixture.fetch,connection:h.fixture.connection};
  const output:string[]=[];
  const log=console.log,error=console.error;
  console.log=(...args:unknown[])=>{output.push(args.map(String).join(' '));};
  console.error=(...args:unknown[])=>{output.push(args.map(String).join(' '));};
  let codes:number[];
  try{
    codes=[
      await main(['associate','b1','lost',pm],env,deps),
      await main(['associate','b1','lost',pm],env,deps),
      await main(['absent','b1','gone'],env,deps),
      await main(['associate','b1','gone','pm_bad!'],env,deps),
      await main(['unknown'],env,deps),
    ];
  }finally{console.log=log;console.error=error;}
  assert.deepEqual(codes,[0,1,0,1,1]);
  assert.equal((await h.row('lost')).provider_market_id,pm);
  assert.equal(await h.signature('gone'),undefined);
  assert.ok(output.length>=5);
  assert.ok(output.every(line=>!line.includes(h.fixture.key)),output.join('\n'));
}));
