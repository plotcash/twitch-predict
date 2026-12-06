import {test,expect} from '@playwright/test';
import {signIn} from './fixtures/phantom.js';

test.use({viewport:{width:360,height:780}});

test('the served app reuses static config and keeps the session uncached',async({page,request})=>{
 const config=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/managed-wallet/config');
 await signIn(page);
 const wallet=await config;
 expect(wallet.status()).toBe(200);
 expect(wallet.headers()['cache-control']).toBe('public, max-age=300');
 expect(wallet.headers()['vary']).toContain('Origin');
 const me=await page.evaluate(async()=>{const response=await fetch('/api/account/me',{headers:{authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return {status:response.status,cache:response.headers.get('cache-control')};});
 expect(me).toEqual({status:200,cache:'no-store'});
 expect((await request.get('/api/plot/v1/config')).headers()['cache-control']).toBe('public, max-age=300');
 expect((await request.get('/api/auth/config')).headers()['cache-control']).toBe('private, max-age=300');
});
