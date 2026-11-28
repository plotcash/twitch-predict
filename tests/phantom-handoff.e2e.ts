import {test,expect} from '@playwright/test';
import {phantomProvider} from './fixtures/phantom.js';
test('an injected mobile wallet connects directly without a Phantom browser loop',async({browser})=>{
  const context=await browser.newContext({userAgent:'iPhone Mobile',viewport:{width:390,height:844}});
  try{const page=await context.newPage();await phantomProvider(page);await page.goto('/app#profile');
    await expect(page.getByRole('link',{name:'Abrir en Phantom'})).toHaveCount(0);
    await page.getByRole('button',{name:'Conectar Phantom',exact:true}).click();
    await expect(page.getByRole('button',{name:'Conectar Phantom',exact:true})).toHaveCount(0);
    // Signing in lands on the feed with a live session, never on a Phantom browser loop.
    await expect(page.locator('#own-balance')).toContainText('10.000');
  }finally{await context.close();}
});

