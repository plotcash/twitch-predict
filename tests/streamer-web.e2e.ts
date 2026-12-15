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
    await expect(page.getByText('Scan the QR to predict',{exact:false})).toBeVisible();
    await expect(page.getByText('sin dinero real')).toHaveCount(0);
  });

  test('overlay follows the live stream and polls only when the stream is blocked',async({page})=>{
    const channel=`obs_${randomUUID().replaceAll('-','').slice(0,8)}`;
    const reads:string[]=[];
    page.on('request',request=>{const {pathname}=new URL(request.url());if(pathname.startsWith('/api/plot/v1/markets'))reads.push(pathname);});
    const feedReads=()=>reads.filter(path=>path==='/api/plot/v1/markets').length;
    const streams=()=>reads.filter(path=>path==='/api/plot/v1/markets/stream').length;
    await page.clock.install();
    await page.goto(`${base}/overlay/twitch/${channel}`);
    // The first event arrived: the overlay is loaded and stays on the stream, with no feed reads in 30 s.
    await expect(page.getByText('No predictions yet.')).toBeVisible();
    await page.clock.runFor(30_000);
    expect(streams()).toBe(1);expect(feedReads()).toBe(0);
    // With the stream blocked it polls every 10 s instead.
    await page.route('**/api/plot/v1/markets/stream*',route=>route.abort());
    reads.length=0;
    await page.reload();
    await page.clock.runFor(5_000);
    // The first poll's result is on screen, so the next poll 10 s later is already scheduled before the clock moves again.
    await expect(page.getByText('No predictions yet.')).toBeVisible();
    expect(feedReads()).toBe(1);
    await page.clock.runFor(10_000);
    await expect.poll(feedReads).toBe(2);
    await expect(page.getByText('No predictions yet.')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('landing search opens the channel page without watch writes',async({page})=>{
    const channel='eggsterr';
    await seedTwitch([]);
    await page.goto(`${base}/#streamer-search`);
    await page.getByLabel('Search streamer').fill(`https://www.twitch.tv/${channel}?ref=home`);
    await page.getByRole('button',{name:'Search',exact:true}).click();
    await expect(page.getByRole('link',{name:/@eggsterr/}).first()).toBeVisible();
    await page.getByRole('link',{name:/@eggsterr/}).first().click();
    await expect(page).toHaveURL(new RegExp(`/app\\?channel=${channel}#markets$`));
    // A public search and visit must not create watch registrations.
    const watched=await page.request.get(`${base}/api/channels`).then(r=>r.json());
    expect(JSON.stringify(watched)).not.toContain(`"${channel}"`);
  });
});

test('public surfaces fit popup and compact widths with readable QR codes',async({page},testInfo)=>{
  for(const width of [700,360]){
    await page.setViewportSize({width,height:600});
    await page.emulateMedia({reducedMotion:'reduce'});
    for(const route of ['/overlay/twitch/demo_streamer']){
      await page.goto(route);
      await expect(page.getByRole('heading',{name:'@demo_streamer',exact:true})).toBeVisible();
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


