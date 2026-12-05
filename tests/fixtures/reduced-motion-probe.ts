import type {Page} from '@playwright/test';

/**
 * Init script that records, with timestamps, every reduced-motion media query the page creates, its `change`
 * events and listeners, each `data-renderer` change, wordmark mounts and lost WebGL contexts. It exists to
 * explain an intermittent CI failure where the wordmark kept animating after reduced motion was turned on.
 */
export function recordReducedMotion(){
 const w=window as unknown as {__reducedMotionLog:string[]};w.__reducedMotionLog=[];
 const log=(m:string)=>w.__reducedMotionLog.push(`${performance.now().toFixed(0)} ${m}`);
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
   if(r.type==='attributes')log(`renderer=${(r.target as Element).getAttribute('data-renderer')}`);
   else for(const node of [...r.addedNodes,...r.removedNodes])if(node instanceof Element&&(node.matches('.plot-balloon-wordmark')||node.querySelector('.plot-balloon-wordmark')))log(`wordmark ${r.addedNodes.length?'added':'removed'}`);
  }}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-renderer'],childList:true});
 });
}

export const markReducedMotion=(page:Page,note:string)=>page.evaluate(m=>(window as unknown as {__reducedMotionLog:string[]}).__reducedMotionLog.push(`${performance.now().toFixed(0)} --- ${m}`),note);

export const reducedMotionReport=(page:Page)=>page.evaluate(()=>JSON.stringify({
 log:(window as unknown as {__reducedMotionLog:string[]}).__reducedMotionLog,
 matchesNow:matchMedia('(prefers-reduced-motion: reduce)').matches,
 wordmarks:document.querySelectorAll('.plot-balloon-wordmark').length,
 hidden:document.hidden,
},null,1));
