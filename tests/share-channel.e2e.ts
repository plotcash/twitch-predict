import {test,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import {phantomProvider} from './fixtures/phantom.js';

test('shared link follows the channel after sign-in and opens its predictions',async({page})=>{
 const channel='shared_streamer';
 await writeFile('test-results/twitch-fixture.json',JSON.stringify([{id:'shared-1',channel,title:'Predicción compartida',status:'ACTIVE',createdAt:new Date().toISOString(),predictionWindowSeconds:600,outcomes:[{id:'yes',title:'Sí',totalPoints:100,totalUsers:1},{id:'no',title:'No',totalPoints:200,totalUsers:2}]}]));
 try{
  await phantomProvider(page);
  await page.goto(`/s/twitch/${channel}`);
  await expect(page).toHaveURL(new RegExp(`/app\\?channel=${channel}#markets$`));
  await page.getByRole('button',{name:'Conectar Phantom',exact:true}).click();
  await expect(page.getByRole('combobox',{name:'Buscar streamer'})).toHaveValue(`@${channel}`);
  await expect(page.getByText('Predicción compartida',{exact:true})).toBeVisible();
  await expect.poll(async()=>page.evaluate(async()=>((await (await fetch('/api/channels')).json()).channels))).toContain(channel);
  await page.reload();await expect(page.getByText('Predicción compartida',{exact:true})).toBeVisible();
  await page.goto(`/join/twitch/${channel}`);await expect(page).toHaveURL(new RegExp(`/app\\?channel=${channel}#markets$`));
 }finally{await writeFile('test-results/twitch-fixture.json','[]');}
});

test('OBS QR points directly to the app',async({page})=>{
 await page.goto('/overlay/twitch/shared_streamer');
 const value=await page.locator('.streamer-qr canvas').evaluate((canvas:HTMLCanvasElement)=>canvas.toDataURL());
 const {PNG}=await import('pngjs');const {default:jsQR}=await import('jsqr');
 const png=PNG.sync.read(Buffer.from(value.split(',')[1],'base64'));
 expect(jsQR.default(new Uint8ClampedArray(png.data),png.width,png.height)?.data).toBe(`${new URL(page.url()).origin}/app?channel=shared_streamer#markets`);
});

test('shared channel survives Twitch OAuth',async({page})=>{
 await writeFile('test-results/twitch-oauth.json',JSON.stringify({id:'123987',login:'oauth_viewer',display_name:'Viewer'}));
 await page.route('https://id.twitch.tv/oauth2/authorize?**',async route=>{const url=new URL(route.request().url()),callback=new URL(url.searchParams.get('redirect_uri')!);callback.searchParams.set('state',url.searchParams.get('state')!);callback.searchParams.set('code','e2e-code');await route.fulfill({status:302,headers:{location:callback.href}});});
 await page.goto('/app?channel=shared_oauth#markets');
 await page.getByRole('button',{name:'Continuar con Twitch'}).click();
 await expect(page.getByRole('combobox',{name:'Buscar streamer'})).toHaveValue('@shared_oauth',{timeout:20000});
 await expect.poll(async()=>page.evaluate(async()=>((await (await fetch('/api/channels')).json()).channels))).toContain('shared_oauth');
});
