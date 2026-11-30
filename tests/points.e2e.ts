import {test,expect,type Page} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {signIn,phantomProvider} from './fixtures/phantom.js';
const fixture=resolve('test-results/twitch-fixture.json');
const base=process.env.APP_URL??'http://twitch-predict.localhost:1358';
async function operator(page:Page,path:string,body:unknown){return page.evaluate(async({path,body})=>{const {token}=await(await fetch('/api/pair')).json();const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(body)});if(!r.ok)throw new Error((await r.json()).error);return r.json();},{path,body});}
async function ownRequest(page:Page,path:string,body:unknown){return page.evaluate(async({path,body})=>{const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')}`},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};},{path,body});}
test.skip(process.env.MARKET_MODE==='solana','Offchain flow');
test('consumer UI: two accounts bet, winner claims, loser cannot claim, refund persists',async({page,browser})=>{
 await signIn(page);const market=await operator(page,'/api/demo',{});
 const stake=async(target:typeof page,key:string,outcome:string,amount:number)=>{await target.reload();await target.getByRole('button',{name:'Mis apuestas',exact:true}).click();await target.getByRole('combobox',{name:'Buscar streamer'}).fill('demo_streamer');await target.getByRole('option').filter({hasText:'@demo_streamer'}).click();await target.locator(`[data-key="${key}"]`).getByRole('button',{name:`Apostar a ${outcome}`,exact:true}).click();await target.getByLabel('Puntos a apostar',{exact:true}).fill(String(amount));await target.getByRole('button',{name:'Confirmar apuesta',exact:false}).click();await expect(target.getByRole('dialog')).toHaveCount(0);};
 await stake(page,market.key,'Gana',300);await expect(page.locator('#own-balance')).toContainText('9.700');
 const second=await browser.newContext();try{const other=await second.newPage();await phantomProvider(other);await other.goto(`${base}/app`);await other.getByRole('button',{name:'Conectar Phantom',exact:true}).click();await other.waitForURL('**/app#markets');await stake(other,market.key,'Pierde',700);await expect(other.locator('#own-balance')).toContainText('9.300');
 await operator(page,'/api/demo/resolve',{key:market.key,winnerId:'victory'});await page.getByRole('button',{name:'Mis jugadas',exact:true}).click();await page.reload();const receipt=page.locator(`[data-position-key="${market.key}"]`);await receipt.getByRole('button',{name:'Cobrar 960 pts',exact:true}).click();await expect(page.locator('#own-balance')).toContainText('10.660');expect((await ownRequest(page,'/api/points/claim',{key:market.key,requestId:randomUUID()})).status).toBe(400);
 await other.getByRole('button',{name:'Mis jugadas',exact:true}).click();await other.reload();const loss=other.locator(`[data-position-key="${market.key}"]`);await expect(loss.locator('.plot-resolution.count')).toHaveAttribute('data-state','lost');await expect(loss.locator('.resolution-label')).toHaveText('Pérdida neta');await expect(loss.locator('.resolution-net')).toHaveText('−700 pts');// The shared resolution card shows the loss and never offers a claim.
 await expect(loss.getByRole('button',{name:/Cobrar/})).toHaveCount(0);
 const refund=await operator(page,'/api/demo',{});await stake(page,refund.key,'Gana',200);await expect(page.locator('#own-balance')).toContainText('10.460');await operator(page,'/api/demo/resolve',{key:refund.key,winnerId:null});await page.getByRole('button',{name:'Mis jugadas',exact:true}).click();await page.reload();const refunded=page.locator(`[data-position-key="${refund.key}"]`);// Automatic refund: credited inside the cancellation itself, no claim button, never double-credited.
await expect(page.locator('#own-balance')).toContainText('10.660');await expect(refunded).toContainText('Reembolso');await expect(refunded.locator('.plot-resolution.count')).toHaveAttribute('data-state','void');await expect(refunded.locator('.resolution-net')).toHaveText('0 pts');await expect(refunded.getByRole('button',{name:/Cobrar/})).toHaveCount(0);expect((await ownRequest(page,'/api/points/claim',{key:refund.key,requestId:randomUUID()})).status).toBe(400);
 }finally{await second.close();}
});
test('following a channel creates a fresh mirror automatically and skips an expired ACTIVE entry',async({page})=>{
  const source={id:randomUUID(),channel:'watched_fixture',title:'Predicción del canal seguido',status:'ACTIVE',createdAt:new Date().toISOString(),predictionWindowSeconds:600,outcomes:[{id:'yes',title:'Sí',totalPoints:999999,totalUsers:100},{id:'no',title:'No',totalPoints:111111,totalUsers:20}]};
  const expired={...source,id:randomUUID(),createdAt:new Date(Date.now()-3600_000).toISOString()};
  await writeFile(fixture,JSON.stringify([expired,source]));
  try {
    await signIn(page);await operator(page,'/api/channels',{channel:source.channel});await page.reload();const card=page.locator(`[data-key="offchain:${source.channel}:${source.id}"]`);await expect(card).toBeVisible();await expect(card.locator('.phone-market-meta')).toContainText('0 pts');
    const response=await page.request.get('/api/markets');const markets=await response.json();expect(markets.some((m:{prediction:{id:string}})=>m.prediction.id===expired.id)).toBe(false);
    const mirrored=await operator(page,'/api/predictions',{...source,title:'Untrusted title'});expect(mirrored.prediction.title).toBe(source.title);expect(mirrored.totalPoints).toBe(0);
  }finally{await writeFile(fixture,'[]');}
});
