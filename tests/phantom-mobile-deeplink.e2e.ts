import {test,expect} from '@playwright/test';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {writeFile} from 'node:fs/promises';
import {randomInt} from 'node:crypto';

for(const device of ['iPhone','Android'])for(const mode of ['new','existing'])test(`${device}: Phantom connect and signature returns to ${mode} account`,async({browser})=>{
 const context=await browser.newContext({userAgent:device==='iPhone'?'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1':'Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36',viewport:{width:390,height:844}});
 const page=await context.newPage();const keys=nacl.box.keyPair(),wallet=nacl.sign.keyPair();let connected=false,signed=false;
 await page.route('https://phantom.com/ul/v1/**',async route=>{
  const url=new URL(route.request().url()),dapp=bs58.decode(url.searchParams.get('dapp_encryption_public_key')!);const shared=nacl.box.before(dapp,keys.secretKey),nonce=nacl.randomBytes(24);let result:object;
  if(url.pathname.endsWith('/connect')){connected=true;result={public_key:bs58.encode(wallet.publicKey),session:'test-session'};}
  else {const payload=nacl.box.open.after(bs58.decode(url.searchParams.get('payload')!),bs58.decode(url.searchParams.get('nonce')!),shared);if(!payload)throw new Error('encrypted request invalid');const body=JSON.parse(new TextDecoder().decode(payload));expect(body.session).toBe('test-session');signed=true;result={signature:bs58.encode(nacl.sign.detached(bs58.decode(body.message),wallet.secretKey))};}
  const data=nacl.box.after(new TextEncoder().encode(JSON.stringify(result)),nonce,shared),redirect=new URL(url.searchParams.get('redirect_link')!);redirect.searchParams.set('nonce',bs58.encode(nonce));redirect.searchParams.set('data',bs58.encode(data));if(url.pathname.endsWith('/connect'))redirect.searchParams.set('phantom_encryption_public_key',bs58.encode(keys.publicKey));await route.fulfill({status:302,headers:{location:redirect.href}});
 });
 try{await page.goto('/app');let accountId='';if(mode==='existing'){await writeFile('test-results/twitch-oauth.json',JSON.stringify({id:String(randomInt(100000,999999999)),login:`viewer_${randomInt(100000,999999)}`,display_name:'Viewer'}));await page.route('https://id.twitch.tv/oauth2/authorize?**',async route=>{const u=new URL(route.request().url()),cb=new URL(u.searchParams.get('redirect_uri')!);cb.searchParams.set('state',u.searchParams.get('state')!);cb.searchParams.set('code','fixture');await route.fulfill({status:302,headers:{location:cb.href}});});await page.goto('/app?connect=twitch');await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true');accountId=await page.evaluate(async()=>{const r=await fetch('/api/account/me',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return (await r.json()).id;});await page.goto('/app#profile');await page.getByRole('region',{name:'Connected accounts'}).locator('.phone-connected-row').filter({hasText:'Phantom'}).getByRole('button',{name:'Connect'}).click();}else await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await expect(page.locator('.phone-app')).toHaveAttribute('data-signed-in','true',{timeout:20000});await expect.poll(()=>connected&&signed,{timeout:20000}).toBe(true);await expect.poll(()=>page.evaluate(()=>localStorage.getItem('plotPhantomMobile')),{timeout:20000}).toBeNull();await page.goto('/app#profile');await expect(page.getByRole('region',{name:'Connected accounts'}).getByText(`${bs58.encode(wallet.publicKey).slice(0,4)}…${bs58.encode(wallet.publicKey).slice(-4)}`)).toBeVisible();if(accountId)expect(await page.evaluate(async()=>{const r=await fetch('/api/account/me',{headers:{Authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return (await r.json()).id;})).toBe(accountId);}finally{await context.close();}
});


test('cancelling Phantom leaves the account unsigned in and permits retry',async({browser})=>{
 const context=await browser.newContext({userAgent:'iPhone Mobile',viewport:{width:390,height:844}});const page=await context.newPage();
 await page.route('https://phantom.com/ul/v1/connect**',async route=>{const url=new URL(route.request().url()),target=new URL(url.searchParams.get('redirect_link')!);target.searchParams.set('errorCode','4001');await route.fulfill({status:302,headers:{location:target.href}});});
 try{await page.goto('/app');await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await expect(page.getByRole('alert')).toContainText('You canceled');expect(await page.evaluate(()=>localStorage.getItem('pointsToken'))).toBeNull();await expect(page.getByRole('button',{name:'Continue with Phantom',exact:true})).toBeVisible();}finally{await context.close();}
});
