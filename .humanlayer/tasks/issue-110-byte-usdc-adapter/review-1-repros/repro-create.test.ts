import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconcileTwitchMarket} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/cloud/plot/twitch.ts';
import {BytePartnerClient} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/markets/byte/partner-client.ts';
import {byteLifecycle} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/src/markets/byte/lifecycle.ts';
import {byteFixture} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/tests/fixtures/byte-transport.ts';
import {sqlOptions,withDatabase} from '/data/home/.t3/worktrees/twitch-predict/agent-issue-110-crear-y-bb79a63c0b8ebdb1/tests/fixtures/database.ts';

test('RPC error after a successful POST leads to a second POST',sqlOptions,()=>withDatabase(async database=>{
  const fixture=byteFixture({});
  const conn:any=fixture.connection;
  const real=conn.getAccountInfo.bind(conn);let fail=true;
  conn.getAccountInfo=async(...a:any[])=>{if(fail){fail=false;throw new Error('fetch failed');}return real(...a);};
  const partner=new BytePartnerClient({key:fixture.key,fetch:fixture.fetch});
  const lifecycle=byteLifecycle({database,partner,connection:conn,alert:()=>{}});
  const key=[database.namespace,'b1','p1'];
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
    VALUES($1,$2,$3,'w','["o1","o2"]',now()+interval '10 minutes',now()+interval '2 hours','T','{"o1":"A","o2":"B"}'::jsonb,'byte-usdc-devnet')`,key);
  const row=async()=>(await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',key)).rows[0];
  await assert.rejects(reconcileTwitchMarket(database.pool,database.namespace,lifecycle,await row()));
  await database.query(`UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds'`);
  await reconcileTwitchMarket(database.pool,database.namespace,lifecycle,await row());
  const posts=fixture.state.calls.filter((c:string)=>c==='POST /api/partner/markets').length;
  console.log('POSTS',posts,'markets on Byte',fixture.state.markets.length);
  assert.equal(posts,2);
}));
