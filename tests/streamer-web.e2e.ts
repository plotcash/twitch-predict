import {signIn} from './fixtures/phantom.js';
import {test,expect} from '@playwright/test';
import {writeFile,rename} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {default as jsQR} from 'jsqr';
import {PNG} from 'pngjs';

async function seedTwitch(predictions:unknown[]){const file=resolve('test-results/twitch-fixture.json');await writeFile(file+'.test',JSON.stringify(predictions));await rename(file+'.test',file);}

test.describe('public streamer web',()=>{
  const base=process.env.APP_URL??'http://twitch-predict.localhost:1358';
  test('overlay renders a compact QR card for OBS without sessions',async({page})=>{
    const channel=`obs_${randomUUID().replaceAll('-','').slice(0,8)}`;
    await page.goto(`${base}/overlay/twitch/${channel}`);
    await expect(page.getByRole('heading',{name:`@${channel}`,exact:true})).toBeVisible();
    await expect(page.locator('.streamer-qr canvas')).toBeVisible();
    await expect(page.getByText('Escaneá el QR y participá',{exact:false})).toBeVisible();
    await expect(page.getByText('sin dinero real')).toHaveCount(0);
  });

  test('landing search opens the channel page without watch writes',async({page})=>{
    const channel='eggsterr';
    await seedTwitch([]);
    await page.goto(`${base}/#streamer-search`);
    await page.getByLabel('Buscar streamer').fill(`https://www.twitch.tv/${channel}?ref=home`);
    await page.getByRole('button',{name:'Buscar',exact:true}).click();
    await expect(page.getByRole('link',{name:/@eggsterr/}).first()).toBeVisible();
    await page.getByRole('link',{name:/@eggsterr/}).first().click();
    await expect(page).toHaveURL(new RegExp(`/app\\?channel=${channel}#markets$`));
    // A public search and visit must not create watch registrations.
    const watched=await page.request.get(`${base}/api/byte/twitch/channels`).then(r=>r.json());
    expect(JSON.stringify(watched)).not.toContain(`"${channel}"`);
  });
});

test('public surfaces fit popup and compact widths with readable QR codes',async({page},testInfo)=>{
  for(const width of [700,360]){
    await page.setViewportSize({width,height:600});
    await page.emulateMedia({reducedMotion:'reduce'});
    for(const route of ['/overlay/twitch/demo_streamer']){
      await page.goto(route);
      await expect(page.locator('.streamer-identity h1')).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      const canvas=page.locator('.streamer-qr canvas');
      if(await canvas.count()){
        await expect.poll(async()=>{
          const png=PNG.sync.read(await canvas.screenshot());
          return jsQR.default(new Uint8ClampedArray(png.data),png.width,png.height)?.data??'';
        }).toContain('/app?channel=demo_streamer#markets');
      }
      await page.screenshot({path:testInfo.outputPath(`${width}-${route.split('/')[1]}.png`),fullPage:true});
    }
  }
});


test('points channel reuses the user card and confirms a points bet without byte transactions',async({page},testInfo)=>{
  await signIn(page);
  const market=await page.evaluate(async()=>{
    const {token}=await (await fetch('/api/pair')).json();
    const response=await fetch('/api/demo',{method:'POST',headers:{Authorization:`Bearer ${token}`}});
    if(!response.ok)throw new Error('Demo seed failed');
    return response.json();
  });
  // Exercise the points transport even when this suite also provisions byte fixtures.
  await page.route('**/api/byte/status',route=>route.fulfill({json:{configured:false}}));
  await page.goto('/s/twitch/demo_streamer');
  const card=page.locator(`[data-key="${market.key}"]`);
  await expect(card).toHaveClass(/phone-market-ember/);
  await expect(card.locator('.phone-market-meta')).toContainText('pts en juego');
  await expect(page.getByText('SOL devnet · sin dinero real',{exact:true})).toHaveCount(0);
  for(const width of [360,700]){
    await page.setViewportSize({width,height:600});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`points-${width}.png`),fullPage:true});
  }
  const posts:string[]=[];
  page.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname);});
  await card.getByRole('button',{name:'Apostar a Gana',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(posts).toEqual([]);
  await page.getByLabel('Puntos a apostar',{exact:true}).fill('100');
  await page.getByRole('button',{name:'Confirmar apuesta',exact:false}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card.locator('.phone-market-meta')).toContainText('100');
  expect(posts).toEqual(['/api/points/bet']);
  const account=await page.evaluate(async()=>fetch('/api/points/me',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}}).then(r=>r.json()));
  expect(account.bets.filter((b:{marketKey:string})=>b.marketKey===market.key)).toHaveLength(1);
  await card.getByRole('link',{name:`Ver detalle: ${market.prediction.title}`}).click();
  await expect(page.getByRole('button',{name:/Volver/}).first()).toBeVisible();
});
