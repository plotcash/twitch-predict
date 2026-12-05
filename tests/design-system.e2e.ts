import {test,expect,type Page} from '@playwright/test';
const probe=()=>{
 const w=window as unknown as {__probe:string[]};w.__probe=[];
 const log=(m:string)=>w.__probe.push(`${performance.now().toFixed(0)} ${m}`);
 const original=window.matchMedia.bind(window);let n=0;
 window.matchMedia=(query:string)=>{
  const mql=original(query);
  if(query.includes('reduced-motion')){
   const id=++n;log(`mql#${id} created matches=${mql.matches}`);
   mql.addEventListener('change',e=>log(`mql#${id} change matches=${(e as MediaQueryListEvent).matches}`));
   const add=mql.addEventListener.bind(mql),remove=mql.removeEventListener.bind(mql);
   mql.addEventListener=((type:string,fn:EventListener,o?:boolean|AddEventListenerOptions)=>{log(`mql#${id} add ${type}`);add(type,fn,o);}) as typeof mql.addEventListener;
   mql.removeEventListener=((type:string,fn:EventListener,o?:boolean|EventListenerOptions)=>{log(`mql#${id} remove ${type}`);remove(type,fn,o);}) as typeof mql.removeEventListener;
  }
  return mql;
 };
 addEventListener('webglcontextlost',e=>log(`webglcontextlost ${(e.target as Element).className||(e.target as Element).tagName}`),true);
 addEventListener('webglcontextrestored',()=>log('webglcontextrestored'),true);
 document.addEventListener('DOMContentLoaded',()=>{
  new MutationObserver(records=>{for(const r of records){
   const el=r.target as Element;
   if(r.type==='attributes'&&r.attributeName==='data-renderer')log(`renderer=${el.getAttribute('data-renderer')}`);
   if(r.type==='childList')for(const node of [...r.addedNodes,...r.removedNodes])if(node instanceof Element&&(node.matches('.plot-balloon-wordmark')||node.querySelector('.plot-balloon-wordmark')))log(`wordmark ${r.addedNodes.length?'added':'removed'}`);
  }}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-renderer'],childList:true});
 });
};
const dump=(page:Page)=>page.evaluate(()=>({
 log:(window as unknown as {__probe:string[]}).__probe,
 matchesNow:matchMedia('(prefers-reduced-motion: reduce)').matches,
 wordmarks:document.querySelectorAll('.plot-balloon-wordmark').length,
 hidden:document.hidden,
}));

test('catalog uses the shared market, validates input, supports dialog keyboard flow, and never sends a transaction',async({page})=>{
 const mutations:string[]=[];page.on('request',r=>{if(r.method()==='POST')mutations.push(r.url());});
 await page.goto('/components.html');await page.evaluate(()=>document.fonts.ready);
 expect(await page.evaluate(()=>document.fonts.check('700 28px Inter'))).toBe(true);
 await expect(page.locator('.catalog-header').getByRole('img',{name:'Plot!',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Probar carga',exact:true}).click();await expect(page.getByRole('button',{name:'Guardando…',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Probar carga',exact:true})).toBeEnabled();
 await page.getByRole('button',{name:'Ver detalle',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).not.toBeVisible();await expect(page.getByRole('button',{name:'Ver detalle',exact:true})).toBeFocused();
 await page.getByLabel('Canal de Twitch',{exact:true}).fill('bad channel');await page.getByRole('button',{name:'Probar validación',exact:true}).click();await expect(page.getByLabel('Canal de Twitch',{exact:true})).toHaveAttribute('aria-invalid','true');
 await page.getByLabel('Canal de Twitch',{exact:true}).fill('ramitapai');await page.getByRole('button',{name:'Probar validación',exact:true}).click();await expect(page.getByLabel('Canal de Twitch',{exact:true})).not.toHaveAttribute('aria-invalid','true');
 await page.getByRole('button',{name:'Reacciona',exact:true}).click();await expect(page.getByRole('img',{name:'Plot mascot celebrating',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Mercados',exact:true}).click();await expect(page.locator('.points-pool')).toContainText('1,200 pts');await page.getByLabel('Points to bet').fill('250');await page.getByRole('button',{name:'Bet on Lo baja',exact:true}).click();await expect(page.locator('.points-message')).toContainText('Vista de prueba: 250 pts');
 await page.getByRole('button',{name:'Cerrado',exact:true}).click();await expect(page.locator('.points-bet')).toHaveCount(0);await expect(page.locator('.points-status')).toContainText('Waiting for the Twitch result');
 await page.getByRole('button',{name:'Resuelto',exact:true}).click();await expect(page.getByRole('article',{name:/^Resolution/})).toContainText('Won');
 await page.getByRole('button',{name:'Anulado',exact:true}).click();await expect(page.getByRole('article',{name:/^Resolution/})).toContainText('Round voided');
 await page.getByRole('button',{name:'Estados',exact:true}).click();await expect(page.getByText('No se pudo guardar la apuesta.',{exact:false})).toBeVisible();await page.getByRole('button',{name:'Ver ejemplo',exact:true}).click();await expect(page.locator('.market-question')).toBeVisible();expect(mutations).toEqual([]);
});
test('catalog families fit narrow viewports and load local fonts and mascot',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 for(const width of [320,390,768,1440]){
  await page.setViewportSize({width,height:900});await page.goto('/components.html');await page.evaluate(()=>document.fonts.ready);
  for(const family of ['Botones y campos','Mercados','Estados','Identidad']){
   await page.getByRole('button',{name:family,exact:true}).click();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  expect(await page.evaluate(()=>getComputedStyle(document.querySelector('.plot-mascot')!).backgroundImage)).toContain('mascot-watching.webp');
  await page.screenshot({path:`test-results/plot-identity-${width}.png`,fullPage:true});
 }
});

test('Dia selection renders the dither shader, disposes button shader, and keeps keyboard choices working',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/components.html#dia');await expect(page.locator('.dia-study')).toBeVisible();
 for(const selector of ['.dia-market','.dia-character'])expect(await page.locator(selector).evaluate(el=>getComputedStyle(el).transform)).toBe('none');
 await expect(page.locator('.plot-dither-field canvas')).toHaveCount(1);
 const choose=page.getByRole('button',{name:'Lo baja · 62,5%',exact:true});await choose.focus();await expect(choose.locator('canvas')).toHaveCount(1);await page.keyboard.press('Enter');await expect(page.locator('.catalog-feedback')).toContainText('Lo baja');
 await page.getByRole('button',{name:'Pausar fondo',exact:true}).click();await expect(page.getByRole('button',{name:'Reanudar fondo',exact:true})).toHaveAttribute('aria-pressed','true');await expect(choose.locator('canvas')).toHaveCount(0);
 await page.getByRole('button',{name:'Simplex',exact:true}).click();await expect(page.getByRole('button',{name:'Simplex',exact:true})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('button',{name:'Repetir animación',exact:true}).click();await expect(page.locator('.plot-balloon-wordmark')).toHaveAttribute('data-renderer','balloon');await page.locator('.plot-balloon-wordmark').scrollIntoViewIfNeeded();await expect(page.locator('.plot-balloon-wordmark canvas')).toHaveAttribute('data-motion','resting');
 for(const width of [320,728,1440]){await page.setViewportSize({width,height:1000});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/plot-dia-${width}.png`,fullPage:true});}
 await page.emulateMedia({reducedMotion:'reduce'});await choose.focus();await expect(choose.locator('canvas')).toHaveCount(0);expect(errors).toEqual([]);
});

test('all button variants share a capsule at rest and only soften while hovered',async({page})=>{
 await page.goto('/components.html');await page.mouse.move(0,0);
 const samples=page.locator('.button-samples').first().locator('[data-slot=button]');
 expect(await samples.count()).toBe(6);
 for(const button of await samples.all()){
  const geometry=await button.evaluate(el=>{const s=getComputedStyle(el);return {radius:s.borderRadius,transform:s.transform,height:el.getBoundingClientRect().height};});
  expect(geometry.radius).toBe('999px');expect(geometry.transform).toBe('none');expect(geometry.height).toBe(44);
 }
 const primary=samples.first();await primary.hover();await expect.poll(()=>primary.evaluate(el=>getComputedStyle(el).transform)).not.toBe('none');
 expect(await primary.evaluate(el=>getComputedStyle(el).borderRadius)).toBe('999px');
 await page.mouse.move(0,0);await expect.poll(()=>primary.evaluate(el=>getComputedStyle(el).transform)).toBe('none');
 await primary.focus();expect(await primary.evaluate(el=>getComputedStyle(el).transform)).toBe('none');
 await page.emulateMedia({reducedMotion:'reduce'});await primary.hover();expect(await primary.evaluate(el=>getComputedStyle(el).transform)).toBe('none');
});

test('black showcase shares the high resolution wordmark across every family without stickers or small annotations',async({browser})=>{
 const context=await browser.newContext({viewport:{width:728,height:1000},deviceScaleFactor:2});
 try{const page=await context.newPage();await page.addInitScript(probe);await page.goto('/components.html');const wordmark=page.locator('.plot-balloon-wordmark');await expect(wordmark).toHaveAttribute('data-renderer','balloon');
  const resolution=await wordmark.evaluate(el=>{const canvas=el.querySelector('canvas')!,image=el.querySelector('img')!;return {pixels:canvas.width,css:canvas.clientWidth,source:image.naturalWidth};});
  expect(resolution.pixels).toBeGreaterThanOrEqual(resolution.css*2);expect(resolution.source).toBeGreaterThanOrEqual(1792);
  for(const family of ['Botones y campos','Mercados','Estados','Identidad','Selección de Dia']){
   await page.getByRole('button',{name:family,exact:true}).click();await expect(wordmark).toBeVisible();expect(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(8, 8, 8)');await expect(page.getByText('Mirá esta.',{exact:true})).toHaveCount(0);await expect(page.locator('.dia-market-note,.dia-references')).toHaveCount(0);
  }
  await page.getByRole('button',{name:'Repetir animación',exact:true}).click();await expect(wordmark).toHaveAttribute('data-renderer','balloon');await expect(wordmark.locator('canvas')).toHaveAttribute('data-motion','resting');
  await page.evaluate(()=>(window as unknown as {__probe:string[]}).__probe.push(`${performance.now().toFixed(0)} --- emulateMedia(reduce)`));await page.emulateMedia({reducedMotion:'reduce'});if(!await expect(wordmark).toHaveAttribute('data-renderer','image',{timeout:5000}).then(()=>true,()=>false)){const late=await expect(wordmark).toHaveAttribute('data-renderer','image',{timeout:20000}).then(()=>true,()=>false);throw new Error(`PROBE wordmark stayed "balloon" 5 s after reduce; switched within 25 s: ${late}\n${JSON.stringify(await dump(page),null,1)}`);}await expect(wordmark.locator('canvas')).toBeHidden();await page.getByRole('button',{name:'Repetir animación',exact:true}).click();await expect(wordmark).toHaveAttribute('data-renderer','image');await expect(wordmark.locator('canvas')).toBeHidden();
 }finally{await context.close();}
});

test('orange hover follows the mouse in pre-styled showcase cards and contextual market',async({page})=>{
 await page.goto('/components.html');
 for(const family of ['Botones y campos','Mercados','Selección de Dia']){
  await page.getByRole('button',{name:family,exact:true}).click();
  const card=family==='Selección de Dia'?page.locator('.dia-market'):family==='Mercados'?page.locator('.market-specimen>div>.specimen'):page.locator('.specimen').filter({has:page.getByRole('heading',{name:'Botones',exact:true})});
  await card.scrollIntoViewIfNeeded();const box=(await card.boundingBox())!;
  for(const [x,y]of [[30,30],[box.width-35,Math.min(box.height-30,180)]]){
   await page.mouse.move(box.x+x,box.y+y);
   await expect.poll(()=>card.evaluate(el=>parseFloat(el.style.getPropertyValue('--spot-x')))).toBeCloseTo(x,0);
   await expect.poll(()=>card.evaluate(el=>parseFloat(el.style.getPropertyValue('--spot-y')))).toBeCloseTo(y,0);
   await expect.poll(()=>card.evaluate(el=>getComputedStyle(el,'::after').opacity)).toBe('1');
  }
  await page.mouse.move(0,0);await page.locator('.catalog-header a').first().focus();await expect.poll(()=>card.evaluate(el=>getComputedStyle(el,'::after').opacity)).toBe('0');
 }
});

test('opposite outcomes use green and red animated rims and matching pool segments',async({page})=>{
 await page.goto('/components.html');
 for(const family of ['Mercados','Selección de Dia']){
  await page.getByRole('button',{name:family,exact:true}).click();const card=family==='Mercados'?page.locator('.market-specimen>div>.specimen'):page.locator('.dia-market');
  const positive=card.locator('button[data-tone=positive]'),negative=card.locator('button[data-tone=negative]');await expect(positive).toHaveCount(1);await expect(negative).toHaveCount(1);
  for(const [button,color]of [[positive,'rgb(66, 201, 138)'],[negative,'rgb(255, 100, 111)']] as const){expect(await button.evaluate(el=>getComputedStyle(el).borderTopColor)).toBe(color);expect(await button.locator('.liquid-metal-surface').evaluate(el=>getComputedStyle(el).animationName)).toBe('outcome-rim');}
  expect(await card.locator('.share-primary').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(66, 201, 138)');expect(await card.locator('.share-secondary').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(255, 100, 111)');
 }
 await page.emulateMedia({reducedMotion:'reduce'});expect(await page.locator('.dia-market [data-tone=positive] .liquid-metal-surface').evaluate(el=>getComputedStyle(el).animationName)).toBe('none');
});

test('the wordmark stays still when reduced motion starts while its image is loading',async({page})=>{
 let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/brand/plot-wordmark.jpg',async route=>{await held;await route.continue();});
 await page.goto('/components.html',{waitUntil:'domcontentloaded'});
 const wordmark=page.locator('.plot-balloon-wordmark');await expect(wordmark).toBeAttached();
 await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
 await page.emulateMedia({reducedMotion:'reduce'});
 const loaded=page.waitForResponse('**/brand/plot-wordmark.jpg');release();await (await loaded).finished();
 await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('.plot-balloon-wordmark img')?.complete);
 // Long enough for the renderer's own copy of the image to load and wrongly start.
 await page.waitForTimeout(500);
 await expect(wordmark).toHaveAttribute('data-renderer','image');await expect(wordmark.locator('canvas')).toBeHidden();
});
