import {test,expect,type Page} from '@playwright/test';
import {signIn} from './fixtures/phantom.js';
async function demo(page:Page){return page.evaluate(async()=>{const {token}=await(await fetch('/api/pair')).json();const response=await fetch('/api/demo',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:'{}'});if(!response.ok)throw new Error(await response.text());return response.json();});}
test.skip(process.env.MARKET_MODE==='solana','Offchain Dia UX');
test('minimal dashboard keeps liquid controls, confirms a real bet and adapts to touch widths',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await signIn(page);const market=await demo(page);await page.reload();
 await page.getByRole('combobox',{name:'Buscar streamer'}).fill('demo_streamer');await page.getByRole('option').filter({hasText:'@demo_streamer'}).click();
 const card=page.locator(`[data-key="${market.key}"]`),yes=card.getByRole('button',{name:'Apostar a Gana',exact:true}),no=card.getByRole('button',{name:'Apostar a Pierde',exact:true});
 await expect(yes).toHaveAttribute('data-tone','positive');await expect(no).toHaveAttribute('data-tone','negative');await yes.focus();await expect(yes.locator('canvas')).toHaveCount(1);await no.focus();await expect(yes.locator('canvas')).toHaveCount(0);
 for(const width of [320,360,700,1440]){await page.setViewportSize({width,height:800});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await expect(page.getByRole('navigation',{name:'Secciones'}).getByRole('button')).toHaveCount(2);}
 await yes.click();await page.getByLabel('Puntos a apostar',{exact:true}).fill('250');await page.getByRole('button',{name:'Confirmar apuesta',exact:false}).click();await expect(page.locator('#own-balance')).toContainText('9.750');
 await page.emulateMedia({reducedMotion:'reduce'});await expect(page.locator('.phone-nav-indicator')).toHaveCSS('transition-duration','0s');expect(errors).toEqual([]);
});
