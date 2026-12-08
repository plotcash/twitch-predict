import type {Frame,Locator,Page} from '@playwright/test';

// Crossmint draws its sign-in, code and checkout forms in the page or in nested iframes: look in every frame.

/** The first visible element matching `selector` in any of `frames` (all of the page's by default), or null. */
export async function visibleIn(page:Page,selector:string,frames:Frame[]=page.frames()):Promise<Locator|null>{
 for(const frame of frames){
  const all=frame.locator(selector);
  for(let i=0,n=await all.count().catch(()=>0);i<n;i++){const one=all.nth(i);if(await one.isVisible().catch(()=>false))return one;}
 }
 return null;
}

/** True when `text` is visible in any of `frames` (all of the page's by default). */
export async function textIn(page:Page,text:string|RegExp,frames:Frame[]=page.frames()):Promise<boolean>{
 for(const frame of frames)if(await frame.getByText(text).first().isVisible().catch(()=>false))return true;
 return false;
}
