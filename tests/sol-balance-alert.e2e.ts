import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {testDatabaseUrl} from './fixtures/database.js';
import {Database} from '../src/cloud/database.js';

test('health exposes the low SOL balance alert without wallet addresses',async({request})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 const database=new Database(testDatabaseUrl!,(await readFile('.e2e-fixtures/namespace','utf8')).trim(),{env:{}});
 try{
  await database.query(`INSERT INTO plot_private.plot_sol_balance_samples(namespace,wallet,lamports,threshold_lamports,burn_lamports_per_day,low,observed_at) VALUES
   ($1,'resolver',5000000000,1000000000,2000000000,false,$2),
   ($1,'payment',400000000,1000000000,200000000,true,$2),
   ($1,'sponsor',3000000000,1000000000,0,false,$2)
   ON CONFLICT(namespace,wallet,observed_at) DO UPDATE SET lamports=EXCLUDED.lamports,threshold_lamports=EXCLUDED.threshold_lamports,burn_lamports_per_day=EXCLUDED.burn_lamports_per_day,low=EXCLUDED.low`,[database.namespace,new Date()]);
  const response=await request.get('/api/health');
  expect(response.status()).toBe(200);
  const body=await response.json();
  expect(body.solBalanceAlert).toBe(true);
  expect(body.solBalances.payment).toMatchObject({lamports:'400000000',thresholdLamports:'1000000000',low:true,burnLamportsPerDay:'200000000',daysLeft:2});
  expect(body.solBalances.resolver).toMatchObject({lamports:'5000000000',thresholdLamports:'1000000000',low:false,burnLamportsPerDay:'2000000000',daysLeft:2.5});
  expect(body.solBalances.sponsor).toMatchObject({lamports:'3000000000',low:false,burnLamportsPerDay:'0',daysLeft:null});
  expect(Object.keys(body.solBalances).sort()).toEqual(['payment','resolver','sponsor']);
  expect(JSON.stringify(body.solBalances)).not.toMatch(/address|wallet|["'][1-9A-HJ-NP-Za-km-z]{32,44}["']/);
 }finally{await database.close();}
});
