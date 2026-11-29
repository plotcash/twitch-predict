import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('restored Pollar session creates no wallet until the login button is pressed',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/pollar-restored-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{'@pollar/react':resolve('tests/fixtures/pollar-react-stub.ts')},define:{'process.env.NODE_ENV':'"production"'}});
 await page.addInitScript(()=>{(window as unknown as {walletCreations:number}).walletCreations=0;(window as unknown as {loginCompleted:number}).loginCompleted=0;});
 await page.route('**/pollar-restored.js',r=>r.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/pollar-restored',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/pollar-restored.js"></script>'}));
 await page.goto('/pollar-restored');await expect(page.getByRole('button',{name:'Continue with Google or email'})).toBeVisible();
 expect(await page.evaluate(()=>(window as unknown as {walletCreations:number}).walletCreations)).toBe(0);
 await page.getByRole('button',{name:'Continue with Google or email'}).click();await expect(page.getByRole('alert')).toContainText('Test wallet creation');
 expect(await page.evaluate(()=>(window as unknown as {walletCreations:number}).walletCreations)).toBe(1);
});
