import {test,expect,type Page} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {signIn} from './fixtures/phantom.js';
async function identity(){const id=String(Date.now()),login=`streamer_${randomUUID().replaceAll('-','').slice(0,8)}`;const user={id,login,display_name:'Streamer de prueba'};await writeFile(resolve('test-results/twitch-oauth.json'),JSON.stringify(user));return user;}
async function provider(page:Page,login:string){await page.route('https://id.twitch.tv/oauth2/authorize?**',async route=>{const url=new URL(route.request().url()),redirect=url.searchParams.get('redirect_uri')!,state=url.searchParams.get('state')!;expect(url.searchParams.get('response_type')).toBe('code');expect(url.searchParams.get('scope')).toBe('');await route.fulfill({contentType:'text/html',body:`<!doctype html><h1>Conectar Twitch</h1><p>Canal de prueba @${login}</p><a href="${redirect}?state=${state}&code=e2e-code">Autorizar canal</a><a href="${redirect}?state=${state}&error=access_denied">Cancelar</a>`});});}
async function me(page:Page){return page.evaluate(async()=>{const r=await fetch('/api/points/me',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return r.json();});}
async function startOAuth(page:Page){const result=await page.evaluate(async()=>{const r=await fetch('/api/twitch/start',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')}`},body:'{}'});if(!r.ok)throw new Error(await r.text());return r.json();});await page.goto(result.url);}
test.skip(process.env.MARKET_MODE==='solana','Offchain Twitch linking');
test('Phantom wallet connects verified Twitch channel through OAuth and can disconnect without losing balance or history',async({page})=>{
  const user=await identity();await signIn(page);const before=await me(page);await provider(page,user.login);await startOAuth(page);
  await expect(page.getByRole('heading',{name:'Conectar Twitch',exact:true})).toBeVisible();await page.getByRole('link',{name:'Autorizar canal',exact:true}).click();await expect(page).toHaveURL(/\/app#profile$/);await expect.poll(async()=>(await me(page)).twitch?.id).toBe(user.id);
  const linked=await me(page);expect(linked.id).toBe(before.id);expect(linked.wallet).toBe(before.wallet);expect(linked.balance).toBe(before.balance);expect(linked.twitch.id).toBe(user.id);expect(linked.streamerChannels).toEqual([]);expect(new URL(page.url()).search).toBe('');
  const activation=await page.evaluate(async()=>fetch('/api/streamer/activate',{method:'POST',headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}}).then(r=>r.status));
  expect(activation).toBeGreaterThanOrEqual(400);
  await expect(page.getByRole('button',{name:'Convertirse en streamer'})).toHaveCount(0);
  await page.reload();await expect.poll(async()=>(await me(page)).twitch?.id).toBe(user.id);
  const disconnected=await page.evaluate(async()=>{const r=await fetch('/api/twitch/disconnect',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${localStorage.getItem('pointsToken')}`},body:'{}'});return r.ok;});expect(disconnected).toBe(true);const after=await me(page);expect(after.twitch).toBeNull();expect(after.balance).toBe(before.balance);expect(after.bets).toEqual(before.bets);
});
test('cancel, forged callback and switching wallets during OAuth cannot grant streamer access',async({page,context})=>{
  const user=await identity();await signIn(page);await provider(page,user.login);await startOAuth(page);await page.getByRole('link',{name:'Cancelar',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Cancelaste');expect((await me(page)).twitch).toBeNull();
  await page.goto('/auth/twitch/callback?state=forged&code=e2e-code');await expect(page.getByRole('alert')).toContainText('No se pudo completar');expect((await me(page)).twitch).toBeNull();
  await startOAuth(page);await expect(page.getByRole('link',{name:'Autorizar canal',exact:true})).toBeVisible();const other=await context.newPage();await other.goto('/app');await other.evaluate(()=>localStorage.removeItem('pointsToken'));await signIn(other);await page.getByRole('link',{name:'Autorizar canal',exact:true}).click();await expect(page.getByRole('alert')).toContainText(/cuenta cambió|account changed/);expect((await me(page)).twitch).toBeNull();await other.close();
});

test('streamer and channel navigation stay absent across old links and refresh',async({page})=>{
 await signIn(page);
 for(const hash of ['markets','profile','streamer','channels','connect']){await page.goto(`/app#${hash}`);await expect(page.getByRole('navigation',{name:'Secciones'}).getByRole('button')).toHaveCount(3);await expect(page.locator('#own-balance')).toContainText('PLOT');await expect(page.locator('#twitch-connection,.twitch-connect')).toHaveCount(0);await expect(page.getByRole('button',{name:'Streamer',exact:true})).toHaveCount(0);}
});
