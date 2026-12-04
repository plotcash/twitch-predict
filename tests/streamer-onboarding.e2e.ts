import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {phantomProvider} from './fixtures/phantom.js';

const newLogin=()=>`streamer_${randomUUID().replaceAll('-','').slice(0,8)}`;
test('a linked Twitch account sees channel tools only with the operator grant',async({page})=>{
 const login=newLogin(),twitch={id:'12345',login,displayName:'Streamer de prueba'};
 const profile={id:'fixture',wallet:'fixture-wallet',twitch,balance:100,bets:[],streamerChannels:[] as string[]};
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 await page.route('**/api/account/me',route=>route.fulfill({json:profile}));
 await page.goto('/app#profile');
 const accounts=page.getByRole('region',{name:'Connected accounts'});
 await expect(accounts.getByText(`@${login}`,{exact:true})).toBeVisible();
 const share=page.getByRole('region',{name:'Your channel'});
 await expect(share).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Convertirse en streamer'})).toHaveCount(0);
 profile.streamerChannels=[login];
 await page.reload();
 await expect(share.getByText(`/app?channel=${login}#markets`,{exact:false})).toBeVisible();
 await expect(share.getByText('Tus predicciones',{exact:true})).toHaveCount(0);
 await expect(share.getByRole('button',{name:'Download'}).first()).toBeVisible();
 await expect(page.getByText('Activar seguimiento')).toHaveCount(0);
 await expect(page.getByText('Comprar y retirar puntos')).toHaveCount(0);
 for(const width of [360,700]){await page.setViewportSize({width,height:600});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
 const download=page.waitForEvent('download');await share.getByRole('button',{name:'Download'}).first().click();expect((await download).suggestedFilename()).toBe(`plot-qr-${login}.png`);
 const overlayDownload=page.waitForEvent('download');await share.getByRole('button',{name:'Download'}).last().click();expect((await overlayDownload).suggestedFilename()).toBe(`plot-overlay-${login}.html`);
 await page.reload();await expect(share).toBeVisible();

});

test('the profile never shows a linked wallet and still lets an account without one link it',async({page})=>{
 const profile={id:'fixture',wallet:'FixtureWa11et' as string|null,twitch:{id:'12345',login:'viewer',displayName:'Viewer'},balance:100,bets:[],streamerChannels:[]};
 await page.addInitScript(()=>localStorage.setItem('pointsToken','fixture'));
 await page.route('**/api/account/me',route=>route.fulfill({json:profile}));
 for(const width of [360,320]){
  await page.setViewportSize({width,height:740});await page.goto('/app#profile');
  const accounts=page.getByRole('region',{name:'Connected accounts'});
  await expect(accounts.getByText('@viewer',{exact:true})).toBeVisible();
  await expect(accounts.getByText('Phantom')).toHaveCount(0);await expect(page.getByText('Fixt…11et')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if(width===360)await page.screenshot({path:'test-results/profile-360.png'});
  await page.goto('about:blank');
 }
 profile.wallet=null;await page.goto('/app#profile');
 await expect(page.locator('.phone-connected-row').filter({hasText:'Phantom'}).getByRole('button',{name:'Connect',exact:true})).toBeVisible();
});

test('a wallet sign-in that fails keeps the account signed out and shows the reason',async({page})=>{
 await phantomProvider(page,undefined,true);await page.goto('/app');
 await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('You canceled');
 await expect(page.getByRole('region',{name:'Sign in'})).toBeVisible();
 expect(await page.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();
});

test('missing Twitch configuration is surfaced instead of a dead connect action',async({page})=>{
 // A server without Twitch credentials must say so, not open a broken provider screen.
 await page.addInitScript(()=>localStorage.setItem('pointsToken','expired-fixture'));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet:'wallet-fixture',twitch:null,balance:100,bets:[],streamerChannels:[]}}));
 await page.route('**/api/twitch/start',route=>route.fulfill({status:400,json:{error:'Falta configurar la app de Twitch en el servidor'}}));
 await page.goto('/app#profile');
 await page.getByRole('region',{name:'Connected accounts'}).getByRole('button',{name:'Connect',exact:true}).first().click();
 await expect(page.getByRole('alert')).toContainText('Falta configurar la app de Twitch');
});

test('Twitch cancellation keeps the account usable and permits a retry',async({page})=>{
 await phantomProvider(page);
 await page.route('https://id.twitch.tv/oauth2/authorize?**',async route=>{const url=new URL(route.request().url());const callback=new URL(url.searchParams.get('redirect_uri')!);callback.searchParams.set('state',url.searchParams.get('state')!);callback.searchParams.set('error','access_denied');await route.fulfill({contentType:'text/html',body:`<a href="${callback.href}">Cancelar</a>`});});
 await page.goto('/app');
 await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await page.waitForURL('**/app#markets');
 await page.goto('/app#profile');
 await page.getByRole('region',{name:'Connected accounts'}).getByRole('button',{name:'Connect',exact:true}).first().click();
 await page.getByRole('link',{name:'Cancelar'}).click();
 await expect(page.getByRole('alert')).toContainText('You canceled the Twitch connection');
 // The session survives the cancelled link, so the user can try again.
 await expect(page.getByRole('region',{name:'Connected accounts'}).getByRole('button',{name:'Connect',exact:true}).first()).toBeEnabled();
});
