import {test,expect} from '@playwright/test';

test('shared market fixture displays the same disabled example at compact widths',async({page})=>{
 const writes:string[]=[];page.on('request',request=>{if(request.method()!=='GET')writes.push(request.url());});
 await page.goto('/shared-market-preview.html');
 for(const width of [360,700]){
  await page.setViewportSize({width,height:800});
  const card=page.locator('.phone-market');
  await expect(card).toContainText('¿Gana la próxima partida?');
  await expect(card).toContainText('3.200');
  await expect(card).toContainText('Cerrada');
  await expect(card.getByRole('button',{name:'Apostar a Sí'})).toBeDisabled();
  await expect(card.getByRole('button',{name:'Apostar a No'})).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }
 expect(writes).toEqual([]);
});
