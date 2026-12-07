import {test,expect} from '@playwright/test';

test('supplied artwork animates on hover, settles at rest and falls back safely',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/');const logo=page.locator('.landing-scene .plot-balloon-wordmark'),canvas=logo.locator('canvas');
 await expect(logo).toHaveAttribute('data-renderer','balloon');await expect(canvas).toHaveAttribute('data-motion','resting');
 const image=await logo.locator('img').evaluate(el=>({width:(el as HTMLImageElement).naturalWidth,src:(el as HTMLImageElement).getAttribute('src'),current:(el as HTMLImageElement).currentSrc}));
 expect(image.width).toBeGreaterThan(0);expect(image.src).toMatch(/^\/brand\/plot-wordmark-1050\.[0-9a-f]{12}\.webp$/);expect(image.current).toMatch(/\/brand\/plot-wordmark-(?:525|1050|1575)\.[0-9a-f]{12}\.webp$/);
 await logo.hover();await expect(canvas).toHaveAttribute('data-motion','reacting');
 await page.mouse.down();await page.screenshot({path:'test-results/plot-balloon-pressed.png'});await page.mouse.up();await page.mouse.move(0,0);await expect(canvas).toHaveAttribute('data-motion','resting');
 const settled=await canvas.evaluate(el=>(el as HTMLCanvasElement).toDataURL());await page.waitForTimeout(200);expect(await canvas.evaluate(el=>(el as HTMLCanvasElement).toDataURL())).toBe(settled);
 await page.emulateMedia({reducedMotion:'reduce'});await expect(logo).toHaveAttribute('data-renderer','image');await expect(canvas).toBeHidden();
 await page.emulateMedia({reducedMotion:'no-preference'});await expect(logo).toHaveAttribute('data-renderer','balloon');await expect(canvas).toHaveAttribute('data-motion','resting');
 await canvas.evaluate(el=>{(el as HTMLCanvasElement).getContext('webgl')!.getExtension('WEBGL_lose_context')!.loseContext();});await expect(logo).toHaveAttribute('data-renderer','image');await expect(logo.getByRole('img')).toHaveCount(0); // Root owns the accessible name; decorative children don't repeat it.
 await expect(page.locator('.landing-scene').getByRole('img',{name:'Plot!',exact:true})).toBeVisible();expect(errors).toEqual([]);
});

test('dashboard keeps a flat background at rest, on hover and with reduced motion',async({page})=>{
 await page.goto('/app');
 await expect(page.locator('.phone-brand img')).toHaveAttribute('src',/^\/brand\/plot-logo\.[0-9a-f]{12}\.webp$/);
 await expect(page.locator('body > .popup-atmosphere')).toHaveCount(0);
 const app=page.locator('.phone-app');
 for(const [width,height] of [[360,800],[700,600],[1440,900]]){
  await page.setViewportSize({width,height});await expect(app).toHaveCSS('background-color','rgb(8, 8, 8)');
  await page.mouse.move(width/2,height/2);
  for(const pseudo of ['::before','::after'])expect(await app.evaluate((el,pseudo)=>{const s=getComputedStyle(el,pseudo);return {display:s.display,image:s.backgroundImage,filter:s.filter};},pseudo)).toEqual({display:'none',image:'none',filter:'none'});
 }
 await page.emulateMedia({reducedMotion:'reduce'});await expect(app).toHaveCSS('background-color','rgb(8, 8, 8)');
});

const wordmarkFile=/\/brand\/plot-wordmark-\d+\.[0-9a-f]{12}\.webp$/;

test('the wordmark downloads once and the texture uses the same image',async({page})=>{
 const requests:string[]=[];
 page.on('request',request=>{if(/plot-wordmark/.test(request.url()))requests.push(new URL(request.url()).pathname);});
 const responses:string[]=[];
 page.on('response',response=>{if(/plot-wordmark/.test(response.url()))responses.push(new URL(response.url()).pathname);});
 await page.goto('/',{waitUntil:'networkidle'});
 await expect(page.locator('.plot-balloon-wordmark')).toHaveAttribute('data-renderer','balloon');
 // The preload in the head, the <img> and the WebGL texture all share one response.
 expect(responses.filter(path=>wordmarkFile.test(path))).toHaveLength(1);
 expect(requests).toHaveLength(1);
 expect(requests[0]).toMatch(wordmarkFile);
});

test('a failed wordmark leaves the static state',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/brand/plot-wordmark-*.webp',route=>route.abort());
 await page.goto('/');
 await expect(page.getByRole('heading',{level:1})).toBeVisible();
 const logo=page.locator('.landing-scene .plot-balloon-wordmark');
 await expect(logo).toBeAttached();
 await page.waitForTimeout(500);
 await expect(logo).toHaveAttribute('data-renderer','image');
 await expect(logo.locator('canvas')).toHaveCSS('opacity','0');await expect(logo.locator('img')).toHaveCSS('opacity','1');
 expect(errors).toEqual([]);
});

// Measured on main before the change (same viewport sizes, default Chromium context), x/y/width/height in CSS px.
const wordmarkBoxes={
 320:{viewport:[320,640],root:{x:16,y:486.09,width:288,height:76},img:{x:-70.4,y:399.68,width:460.8,height:259.19}},
 360:{viewport:[360,740],root:{x:16,y:486.09,width:328,height:76},img:{x:-82.4,y:382.4,width:524.8,height:295.19}},
 768:{viewport:[768,900],root:{x:184,y:470.25,width:400,height:128},img:{x:64,y:361.45,width:640,height:360}},
 1280:{viewport:[1280,800],root:{x:750.63,y:132,width:400,height:160},img:{x:630.63,y:39.2,width:640,height:360}},
} as const;

test('the wordmark keeps its box at 320, 360, 768 and 1280 px',async({page})=>{
 for(const [width,expected] of Object.entries(wordmarkBoxes)){
  await page.setViewportSize({width:expected.viewport[0],height:expected.viewport[1]});
  await page.goto('/',{waitUntil:'networkidle'});
  const logo=page.locator('.landing-scene .plot-balloon-wordmark');
  await expect(logo).toHaveAttribute('data-renderer','balloon');
  const boxes={root:await logo.boundingBox(),img:await logo.locator('img').boundingBox()};
  for(const [name,box] of Object.entries(boxes)){
   const want=expected[name as 'root'|'img'];
   for(const key of ['x','y','width','height'] as const)expect(Math.abs(box![key]-want[key]),`${width}px ${name}.${key}: ${box![key]} vs ${want[key]}`).toBeLessThanOrEqual(1);
  }
 }
});
