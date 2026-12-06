import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqlOptions,withDatabase} from './fixtures/database.js';

// The feed query as it was before #129: older code must keep running with the new table in place (rollback).
const previousReadMarkets=`SELECT market.*,game.name AS game_name,COALESCE(market.broadcaster_login,label.login) AS channel_login,CASE WHEN market.source='lol' THEN lol.evidence END AS lol_evidence FROM plot_private.plot_twitch_markets market
 LEFT JOIN plot_private.games game ON game.id=market.game_id
 LEFT JOIN plot_private.lol_market_resolution lol USING(namespace,broadcaster,prediction)
 LEFT JOIN LATERAL(SELECT identity.login FROM plot_private.account_identities identity JOIN plot_private.identity_roles role ON role.namespace=identity.namespace AND role.account_id=identity.account_id AND role.is_streamer WHERE identity.namespace=market.namespace AND identity.provider='twitch' AND identity.subject=market.broadcaster LIMIT 1) label ON true
 WHERE market.namespace=$1 AND ($2::text IS NULL OR(market.broadcaster=$2 AND market.prediction LIKE 'plot-%')) ORDER BY market.created_at DESC NULLS LAST,market.closes_at DESC,market.broadcaster,market.prediction LIMIT 100`;

test('plot_market_views migration is idempotent and the previous readMarkets SQL runs the same',sqlOptions,()=>withDatabase(async database=>{
  await database.migrate();
  // Applying the file again (as a re-run would) does not fail either.
  await database.query(readFileSync('migrations/024-plot-market-views.sql','utf8'));
  const {rows:key}=await database.query<{column_name:string}>(`SELECT attribute.attname AS column_name FROM pg_index ix
    JOIN pg_attribute attribute ON attribute.attrelid=ix.indrelid AND attribute.attnum=ANY(ix.indkey)
    WHERE ix.indrelid='plot_private.plot_market_views'::regclass AND ix.indisprimary ORDER BY array_position(ix.indkey,attribute.attnum)`);
  assert.deepEqual(key.map(row=>row.column_name),['namespace','broadcaster','prediction']);
  const {rows:columns}=await database.query<{column_name:string;is_nullable:string;data_type:string}>(
    "SELECT column_name,is_nullable,data_type FROM information_schema.columns WHERE table_schema='plot_private' AND table_name='plot_market_views' ORDER BY ordinal_position");
  assert.deepEqual(columns.map(column=>[column.column_name,column.data_type,column.is_nullable]),[
    ['namespace','text','NO'],['broadcaster','text','NO'],['prediction','text','NO'],['view','jsonb','YES'],['final','boolean','NO'],['observed_at','timestamp with time zone','NO']]);
  const close=new Date(Date.now()+600_000);
  await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at)
    VALUES($1,'123','plot-a','wallet','["o1","o2"]',$2,$3)`,[database.namespace,close,new Date(close.getTime()+3_600_000)]);
  await database.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) VALUES($1,'123','plot-a','{"chainStatus":"open"}')`,[database.namespace]);
  for(const filter of [null,'123']){
    const {rows}=await database.query(previousReadMarkets,[database.namespace,filter]);
    assert.deepEqual(rows.map(row=>[row.broadcaster,row.prediction]),[['123','plot-a']]);
  }
}));
