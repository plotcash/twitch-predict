import {test,expect,type Page} from '@playwright/test';

// Diagnostic only (do not merge): repeats the reduced-motion step of the "black showcase" test and, when the
// wordmark does not switch to the still image, reports what the page saw.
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

for(let run=1;run<=25;run++)test(`wordmark reduced-motion probe #${run}`,async({browser})=>{
 const context=await browser.newContext({viewport:{width:728,height:1000},deviceScaleFactor:2});
 try{
  const page=await context.newPage();await page.addInitScript(probe);await page.goto('/components.html');
  const wordmark=page.locator('.plot-balloon-wordmark');await expect(wordmark).toHaveAttribute('data-renderer','balloon');
  for(const family of ['Botones y campos','Mercados','Estados','Identidad','Selección de Dia']){await page.getByRole('button',{name:family,exact:true}).click();await expect(wordmark).toBeVisible();}
  await page.getByRole('button',{name:'Repetir animación',exact:true}).click();await expect(wordmark).toHaveAttribute('data-renderer','balloon');await expect(wordmark.locator('canvas')).toHaveAttribute('data-motion','resting');
  await page.evaluate(()=>(window as unknown as {__probe:string[]}).__probe.push(`${performance.now().toFixed(0)} --- emulateMedia(reduce)`));
  await page.emulateMedia({reducedMotion:'reduce'});
  const switched=await expect(wordmark).toHaveAttribute('data-renderer','image',{timeout:5000}).then(()=>true,()=>false);
  if(switched&&!process.env.PROBE_DUMP)return;
  const late=await expect(wordmark).toHaveAttribute('data-renderer','image',{timeout:20000}).then(()=>true,()=>false);
  throw new Error(`PROBE wordmark stayed "balloon" 5 s after reduce; switched within 25 s: ${late}\n${JSON.stringify(await dump(page),null,1)}`);
 }finally{await context.close();}
});
