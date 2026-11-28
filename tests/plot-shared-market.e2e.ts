import {test,expect} from '@playwright/test';

test('shared PLOT app renders PhoneApp shell, search, detail back-navigation, and u64 stakes at 360px and 700x600 without mock CTAs',async({page})=>{
 await page.setViewportSize({width:360,height:640});
 await page.route('**/api/plot/v1/packages',route=>route.fulfill({json:{network:'devnet',solEnabled:true,packages:[{id:'small',plot:'600',lamports:'1000'},{id:'medium',plot:'400',lamports:'1000'}]}}));
 await page.route('**/api/plot/v1/markets',route=>route.fulfill({json:{markets:[
  {id:'channel:prediction',broadcasterId:'channel',predictionId:'prediction',marketIdentity:'a'.repeat(64),title:'¿Gana la ronda?',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'9007199254740993'},{id:'no',label:'No',optionIndex:1,stake:'7'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'},
  {id:'other:match',broadcasterId:'other',predictionId:'match',marketIdentity:'b'.repeat(64),title:'¿Habrá overtime?',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'500'},{id:'no',label:'No',optionIndex:1,stake:'500'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'},
 ]}}));
 await page.goto('/plot-markets.html');
 await expect(page.getByRole('navigation',{name:'Secciones'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Mis apuestas'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Saldo'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Mi perfil'})).toBeVisible();
 await expect(page.getByText(/simular|simulada|mock/i)).toHaveCount(0);

 const firstCard=page.locator('[data-key="channel:prediction"]');
 await expect(firstCard).toContainText('¿Gana la ronda?');
 await expect(firstCard).toContainText('9.007.199.254.741.000');
 await expect(firstCard).toContainText('PLOT en juego');
 await expect(firstCard.getByRole('button',{name:/Sí/})).toBeDisabled();

 const search=page.getByRole('combobox',{name:'Buscar streamer'});
 await search.fill('other');
 await expect(page.locator('[data-key="channel:prediction"]')).toHaveCount(0);
 await expect(page.locator('[data-key="other:match"]')).toBeVisible();
 await page.getByRole('button',{name:'Limpiar búsqueda'}).click();
 await expect(firstCard).toBeVisible();

 await firstCard.getByRole('link',{name:'Ver detalle: ¿Gana la ronda?'}).click();
 await expect(page.getByRole('region',{name:'Detalle del mercado'})).toBeVisible();
 const fontsLoaded=await page.evaluate(async()=>{
  await document.fonts.ready;
  const headingFont=getComputedStyle(document.querySelector('.detail-heading h2')!).fontFamily;
  const bodyFont=getComputedStyle(document.querySelector('.phone-app')!).fontFamily;
  const figureFont=getComputedStyle(document.querySelector('.detail-side-content strong')!).fontFamily;
  return {
   headingFont,
   bodyFont,
   figureFont,
   inter:document.fonts.check('16px Inter'),
   fraunces:document.fonts.check('600 24px Fraunces'),
   spaceGrotesk:document.fonts.check('500 42px "Space Grotesk"'),
  };
 });
 expect(fontsLoaded.headingFont).toContain('Fraunces');
 expect(fontsLoaded.bodyFont).toContain('Inter');
 expect(fontsLoaded.figureFont).toContain('Space Grotesk');
 expect(fontsLoaded.inter).toBe(true);
 expect(fontsLoaded.fraunces).toBe(true);
 expect(fontsLoaded.spaceGrotesk).toBe(true);
 await page.getByRole('button',{name:'Volver'}).click();
 await expect(firstCard).toBeVisible();

 await page.setViewportSize({width:700,height:600});
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth);
 expect(overflow).toBe(false);
});
