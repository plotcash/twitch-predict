import {test,expect} from '@playwright/test';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
test.skip(process.env.E2E_MARKET_MODE!=='byte','Uses the isolated Byte and Twitch transports');
test('a confirmed orphaned lock voids Byte once and displays a refund without profit',async({page:panel})=>{
 const base=process.env.APP_URL??'http://twitch-predict.localhost:1358',channel=`orphan_${randomUUID().replaceAll('-','').slice(0,10)}`;
 const native={id:randomUUID(),channel,title:'Orphaned locked round',status:'ACTIVE',createdAt:new Date().toISOString(),predictionWindowSeconds:600,winningOutcome:null,lockedAt:null as string|null,outcomes:[{id:'yes',title:'Legion'},{id:'no',title:'BB'}],inactive:false};
 const twitchFile=resolve('test-results/twitch-fixture.json'),byteFile=resolve('test-results/byte-fixture.json');
 await writeFile(twitchFile,JSON.stringify([native]));await writeFile(byteFile,JSON.stringify({markets:[],signatures:{},broadcasts:0,resolutions:0,invalidations:0,syncs:0}));
 try{
  await panel.goto(`${base}/app?channel=${channel}`);
  await panel.getByLabel('Canal de Twitch',{exact:true}).fill(channel);
  await panel.getByRole('button',{name:'Seguir canal',exact:true}).click();
  await expect(panel.getByText(`Siguiendo @${channel}.`,{exact:false})).toBeVisible();
  await expect(panel.getByRole('heading',{name:native.title,exact:true})).toBeVisible({timeout:20000});
  const state=JSON.parse(await readFile(byteFile,'utf8'));Object.assign(state.markets[0],{closeMs:Date.now()-1000,bettable:false,resolvable:true,pools:[20000000,10000000],total:30000000,bettors:2});await writeFile(byteFile+'.update',JSON.stringify(state));await rename(byteFile+'.update',byteFile);
  native.status='LOCKED';native.lockedAt=new Date().toISOString();await writeFile(twitchFile,JSON.stringify([native]));
  await expect(panel.getByText('Esperando resultado',{exact:true})).toBeVisible();expect(JSON.parse(await readFile(byteFile,'utf8')).invalidations).toBe(0);
  // The ID endpoint still returns LOCKED while the successful channel listing omits it.
  native.inactive=true;await writeFile(twitchFile,JSON.stringify([native]));
  await expect.poll(async()=>JSON.parse(await readFile(byteFile,'utf8')).invalidations,{timeout:20000}).toBe(1);
  await expect(panel.locator('.plot-resolution .resolution-result')).toHaveText('Ronda anulada',{timeout:15000});await expect(panel.locator('.resolution-net')).toHaveCount(0);await expect(panel.getByText('Esperando resultado',{exact:true})).toHaveCount(0);
  const response=await panel.request.get(`${base}/api/byte/markets`),market=(await response.json()).markets.find((m:{id:string})=>m.id===state.markets[0].id);
  expect(market.status).toBe('invalid');expect(market.winner).toBeNull();expect(market.notes.resolution.winner).toBeNull();expect(market.invalidReason).toContain('sin ganancias');expect(market.total).toBe(30000000);
  const final=JSON.parse(await readFile(byteFile,'utf8'));expect(final.resolutions).toBe(0);expect(final.broadcasts).toBe(0);
  await panel.reload();await expect(panel.locator('.plot-resolution .resolution-result')).toHaveText('Ronda anulada');await panel.getByRole('button',{name:'Actualizar mercados',exact:true}).click();await expect(panel.getByRole('button',{name:'Actualizar mercados',exact:true})).toBeEnabled();expect(JSON.parse(await readFile(byteFile,'utf8')).invalidations).toBe(1);
 }finally{await writeFile(twitchFile,'[]');}
});
