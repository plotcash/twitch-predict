import {test,expect} from '@playwright/test';
import {build} from 'esbuild';

for(const width of [360,700])test(`market creation closes the form and keeps controls usable at ${width}px`,async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-manager-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'}});
 let phase='open',created=false;
 const attempts:string[]=[];
 await page.setViewportSize({width,height:600});
 await page.route('**/manager-harness.js',r=>r.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/manager-harness',r=>r.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div id="root"></div><script type="module" src="/manager-harness.js"></script>`}));
 await page.route(url=>url.pathname==='/api/plot/v1/markets'&&url.searchParams.get('plotBroadcaster')==='123',r=>{
  const previous={id:'123:plot-test',broadcasterId:'123',predictionId:'plot-test',title:'T1 or BLG',twitchStatus:phase,chainStatus:phase,options:[{id:'0',label:'T1'},{id:'1',label:'BLG'}]};
  const next={...previous,id:'123:plot-new',predictionId:'plot-new',title:'Nuevo mercado',twitchStatus:'open',chainStatus:'open'};
  return r.fulfill({json:{markets:created?[next,previous]:[previous]}});
 });
 await page.route('**/api/plot/manage/create',r=>{
  attempts.push(r.request().postDataJSON().intentId);
  if(attempts.length===1)return r.fulfill({status:503,json:{error:'Intentá de nuevo'}});
  created=true;
  return r.fulfill({status:201,json:{id:'plot-new',status:'pending_chain'}});
 });
 await page.route('**/api/plot/manage/action',r=>{phase='locked';return r.fulfill({json:{ok:true}});});
 await page.goto('/manager-harness');
 await expect(page.getByRole('heading',{name:'T1 or BLG'})).toBeVisible();
 await expect(page.getByText('T1',{exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Your channel'})).toHaveCSS('font-family',/Inter/);
 await expect(page.getByRole('heading',{name:'T1 or BLG'})).toHaveCSS('font-family',/Inter/);
 const card=page.locator('.phone-manager-chain-market').first();
 await expect(card).toHaveCSS('border-top-color','rgba(255, 120, 68, 0.65)');
 await expect(card.getByText('Bets open')).toHaveCSS('animation-name','none');
 await page.screenshot({path:`test-results/streamer-popup-${width}.png`,animations:'disabled'});
 await page.getByRole('button',{name:'Close bets'}).click();
 const radio=page.getByRole('radio',{name:'T1'});await expect(radio).toBeVisible();await radio.check();
 await expect(page.getByRole('button',{name:'Confirm winner'})).toBeEnabled();
 await page.getByRole('button',{name:'Create market',exact:true}).click();
 const form=page.getByRole('form',{name:'Create market'});
 await form.getByLabel('Question').fill('Nuevo mercado');
 await form.getByRole('textbox',{name:'Option 1'}).fill('Sí');
 await form.getByRole('textbox',{name:'Option 2'}).fill('No');
 await form.getByRole('button',{name:'Create market',exact:true}).click();
 await expect(form.getByRole('alert')).toHaveText('Intentá de nuevo');
 await form.getByRole('button',{name:'Create market',exact:true}).click();
 await expect(form).toHaveCount(0);
 await expect(page.locator('.phone-manager-chain-market h2')).toHaveText(['Nuevo mercado','T1 or BLG']);
 expect(attempts).toEqual([attempts[0],attempts[0]]);
 const box=await radio.boundingBox();expect(box!.width).toBeLessThanOrEqual(24);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('bounty option picker at 360 and 320',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-manager-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'}});
 const bodies:{backedOption?:number;options:string[]}[]=[];
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.route('**/manager-harness.js',r=>r.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/manager-harness',r=>r.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div id="root"></div><script type="module" src="/manager-harness.js"></script>`}));
 await page.route(url=>url.pathname==='/api/plot/v1/markets',r=>r.fulfill({json:{markets:[]}}));
 await page.route('**/api/plot/manage/create',r=>{bodies.push(r.request().postDataJSON());return r.fulfill({status:201,json:{id:`plot-${bodies.length}`,status:'pending_chain'}});});
 for(const [width,height] of [[360,800],[320,740]] as const){
  await page.setViewportSize({width,height});
  await page.goto('/manager-harness');
  for(const choose of [true,false]){
   await page.getByRole('button',{name:'Create market',exact:true}).click();
   const form=page.getByRole('form',{name:'Create market'});
   const group=form.getByRole('group',{name:'Bounty option'});
   await expect(group).toBeVisible();
   await expect(form.getByText("Viewers can add a USDC bounty to this option. Pick the outcome you're playing for.")).toBeVisible();
   // Empty options are named by position; the first is backed unless the streamer picks the other.
   await expect(group.getByRole('radio',{name:'Option 1'})).toBeChecked();
   await expect(group.getByRole('radio',{name:'Option 2'})).not.toBeChecked();
   await form.getByLabel('Question').fill('Who wins the next fight?');
   await form.getByRole('textbox',{name:'Option 1'}).fill('Blue');
   await form.getByRole('textbox',{name:'Option 2'}).fill('Red');
   const blue=group.getByRole('radio',{name:'Blue'}),red=group.getByRole('radio',{name:'Red'});
   await expect(blue).toBeChecked();
   for(const option of ['Blue','Red']){
    const box=await group.locator('label',{hasText:option}).boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);expect(box!.width).toBeGreaterThanOrEqual(44);
   }
   if(choose){await group.locator('label',{hasText:'Red'}).click();await expect(red).toBeChecked();await expect(blue).not.toBeChecked();}
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   if(choose)await page.screenshot({path:test.info().outputPath(`bounty-option-${width}.png`),fullPage:true,animations:'disabled'});
   await form.getByRole('button',{name:'Create market',exact:true}).click();
   await expect(form).toHaveCount(0);
   expect(bodies.at(-1)).toMatchObject({options:['Blue','Red'],backedOption:choose?1:0});
  }
 }
 expect(bodies).toHaveLength(4);
});
