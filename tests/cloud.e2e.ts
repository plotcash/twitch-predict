import {test,expect} from '@playwright/test';
import {writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {phantomProvider,testWallet} from './fixtures/phantom.js';
import {Documents} from '../src/cloud/documents.js';
const origin=process.env.PLOT_CLOUD_URL;
test.skip(!origin,'Cloud deployment validation is opt-in');
test('public HTTPS wallet login grants no bridge or operator privileges',async({page:web,request})=>{
 const wallet=testWallet();
 await mkdir('artifacts/cloud',{recursive:true});
 await writeFile(join('artifacts/cloud','test-wallet-'+wallet.address+'.json'),JSON.stringify({wallet:wallet.address,scenario:'cloud E2E',createdAt:new Date().toISOString()}));
 try{
  await phantomProvider(web,wallet);await web.goto(`${origin}/app`);await web.getByRole('button',{name:/^(Continue with|Conectar) Phantom$/}).click();
  await expect.poll(()=>web.evaluate(async()=>{const r=await fetch('/api/points/me',{headers:{authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return (await r.json()).wallet; })).toBe(wallet.address);await expect(web.getByRole('button',{name:'Operador',exact:true})).toHaveCount(0);
  expect((await request.get(`${origin}/api/pair`)).status()).toBe(404);
  expect((await request.post(`${origin}/api/byte/markets`,{headers:{origin:origin!,'sec-fetch-site':'same-origin'},data:{}})).status()).toBe(403);
  await web.screenshot({path:'test-results/cloud-web.png',fullPage:true});
 }finally{
  if(process.env.PLOT_STAGING_DATABASE_URL){const docs=new Documents(process.env.PLOT_STAGING_DATABASE_URL,'plot-staging');try{
   await docs.update('points',()=>({}),raw=>{const s=raw as {accounts:Record<string,{wallet?:string}>;bets:{accountId:string}[];sessions:Record<string,string>;ledger:{accountId:string}[]};for(const [id,a] of Object.entries(s.accounts??{}))if(a.wallet===wallet.address){if(s.bets.some(b=>b.accountId===id))throw new Error('Cannot clean a test account with bets');delete s.accounts[id];s.sessions=Object.fromEntries(Object.entries(s.sessions).filter(([,v])=>v!==id));s.ledger=s.ledger.filter(l=>l.accountId!==id);}});
  }finally{await docs.close();}}
 }
});
