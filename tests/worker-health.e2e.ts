import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {testDatabaseUrl} from './fixtures/database.js';
import {Database} from '../src/cloud/database.js';

test('/api/health tells an idle, an active and a stale worker apart',async({request})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 const database=new Database(testDatabaseUrl!,(await readFile('.e2e-fixtures/namespace','utf8')).trim(),{env:{}});
 const worker=async()=>{const response=await request.get('/api/health');expect(response.status()).toBe(200);const body=await response.json();expect(body.ok).toBe(true);return body.worker;};
 try{
  await database.query("DELETE FROM plot_private.leases WHERE namespace=$1 AND name='twitch-worker'",[database.namespace]);
  expect(await worker()).toBe('idle');
  await database.query("INSERT INTO plot_private.leases(namespace,name,owner,expires_at) VALUES($1,'twitch-worker','e2e',now()+interval '30 seconds')",[database.namespace]);
  expect(await worker()).toBe('active');
  await database.query("UPDATE plot_private.leases SET heartbeat=now()-interval '10 minutes' WHERE namespace=$1 AND name='twitch-worker'",[database.namespace]);
  expect(await worker()).toBe('stale');
 }finally{
  await database.query("DELETE FROM plot_private.leases WHERE namespace=$1 AND name='twitch-worker'",[database.namespace]);
  await database.close();
 }
});
