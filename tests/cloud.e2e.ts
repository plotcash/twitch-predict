import {test,expect} from '@playwright/test';
import {signIn} from './fixtures/phantom.js';
test('SQL-backed wallet login has no legacy trading or operator routes',async({page,request})=>{
 const wallet=await signIn(page);
 await expect.poll(()=>page.evaluate(async()=>{const r=await fetch('/api/account/me',{headers:{authorization:`Bearer ${localStorage.getItem('pointsToken')}`}});return (await r.json()).wallet;})).toBe(wallet.address);
 expect((await request.get('/api/pair')).status()).toBe(404);
 expect((await request.post('/api/byte/markets',{data:{}})).status()).toBe(404);
 expect((await request.post('/api/points/bet',{data:{}})).status()).toBe(404);
});
