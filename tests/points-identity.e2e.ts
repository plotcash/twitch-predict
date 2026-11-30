import {test,expect,type Page,type BrowserContext} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
async function twitch(target:Page|BrowserContext){
 const id=String(Date.now()),login=`viewer_${randomUUID().replaceAll('-','').slice(0,9)}`;
 await writeFile(resolve('.e2e-fixtures/twitch-oauth.json'),JSON.stringify({id,login,display_name:login}));
 await target.route('https://id.twitch.tv/oauth2/authorize?**',async route=>{
  const url=new URL(route.request().url()),callback=new URL(url.searchParams.get('redirect_uri')!);
  callback.searchParams.set('state',url.searchParams.get('state')!);callback.searchParams.set('code','e2e-code');
  await route.fulfill({status:302,headers:{location:callback.href}});
 });
 return {id,login};
}
async function api(page:Page,path:string,body?:object){
 return page.evaluate(async({path,body})=>{
  const r=await fetch(path,{method:body?'POST':'GET',headers:{'content-type':'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')??''}`},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,body:await r.json()};
 },{path,body});
}
async function demo(page:Page){return page.evaluate(async()=>{
 const {token}=await(await fetch('/api/pair')).json();
 return (await fetch('/api/demo',{method:'POST',headers:{Authorization:`Bearer ${token}`}})).json();
});}

test('anonymous, expired and providerless sessions show a login card without profile or active bets',async({page})=>{
 await page.goto('/app#profile');
 const login=page.getByRole('region',{name:'Sign in'});
 await expect(login.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
 // Without an injected wallet the card offers the Phantom install handoff instead of a dead button.
 await login.getByRole('button',{name:'Continue with Phantom'}).click();await expect(login.getByRole('link',{name:'Instalar Phantom'})).toBeVisible();
 await expect(page.locator('.phone-profile,.phone-market')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'My profile',exact:true})).toBeHidden();
 await expect(page.locator('#own-balance')).toBeHidden();
 for(const width of [700,360]){
  await page.setViewportSize({width,height:600});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/points-sign-in-${width}.png`});
 }
 await page.evaluate(()=>localStorage.setItem('pointsToken','expired-session'));
 await page.reload();await expect(login).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();
 await twitch(page);await page.goto('/app?connect=twitch');
 await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true',{timeout:20000});await page.goto('/app#profile');await expect(page.locator('.phone-profile')).toBeVisible({timeout:20000});
 const me=await api(page,'/api/points/me');expect(me.body.wallet).toBeNull();expect(me.body.balance).toBe(10000);
 const market=await demo(page);
 await page.getByRole('button',{name:'Desconectar',exact:true}).click();
 await expect(login).toBeVisible();
 await page.goto('/app');await expect(login).toBeVisible();await expect(page.locator('#own-balance')).toBeHidden();
 await expect(page.locator('.phone-profile,.phone-market,.phone-position')).toHaveCount(0);
 const denied=await api(page,'/api/points/bet',{key:market.key,outcomeId:'victory',amount:100,requestId:randomUUID()});
 expect(denied.status).toBe(400);expect(denied.body.error).toContain('Twitch o Phantom');
 await page.goto('/app?connect=twitch');await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true',{timeout:20000});await page.goto('/app#profile');await expect(page.locator('.phone-profile')).toBeVisible({timeout:20000});
 const restored=await api(page,'/api/points/me');expect(restored.body.id).toBe(me.body.id);expect(restored.body.balance).toBe(10000);
 expect(restored.body.ledger.filter((l:{kind:string})=>l.kind==='welcome')).toHaveLength(1);
});
