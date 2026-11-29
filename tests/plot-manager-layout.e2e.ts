import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';

for(const width of [360,700])test(`created market and winner controls fit at ${width}px`,async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-manager-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false});
 let phase='open';
 await page.setViewportSize({width,height:600});
 await page.route('**/manager-harness.js',r=>r.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/manager-harness',r=>r.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width"><style>${readFileSync('public/mobile-app.css','utf8')}</style><div id="root"></div><script type="module" src="/manager-harness.js"></script>`}));
 await page.route('**/api/plot/v1/markets',r=>r.fulfill({json:{markets:[{id:'123:plot-test',broadcasterId:'123',predictionId:'plot-test',title:'T1 or BLG',twitchStatus:phase,chainStatus:phase,options:[{id:'0',label:'T1'},{id:'1',label:'BLG'}]}]}}));
 await page.route('**/api/plot/manage/action',r=>{phase='locked';return r.fulfill({json:{ok:true}});});
 await page.goto('/manager-harness');
 await expect(page.getByRole('heading',{name:'T1 or BLG'})).toBeVisible();
 await expect(page.getByText('T1',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Close bets'}).click();
 const radio=page.getByRole('radio',{name:'T1'});await expect(radio).toBeVisible();await radio.check();
 await expect(page.getByRole('button',{name:'Confirm winner'})).toBeEnabled();
 const box=await radio.boundingBox();expect(box!.width).toBeLessThanOrEqual(24);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
