import {test,expect,type Locator,type Page} from '@playwright/test';
import {build} from 'esbuild';

const minHeight=async(locators:Locator[])=>{for(const l of locators)expect((await l.boundingBox())!.height).toBeGreaterThanOrEqual(44);};
const noOverflow=async(page:Page)=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

test('Byte pools show in USDC in the streamer console at 360 and 320',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-manager-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'}});
 let phase='open',winnerId:string|null=null;
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.route('**/manager-harness.js',r=>r.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/manager-harness',r=>r.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div id="root"></div><script type="module" src="/manager-harness.js"></script>`}));
 await page.route(url=>url.pathname==='/api/plot/v1/markets'&&url.searchParams.get('plotBroadcaster')==='123',r=>{
  const closesAt=new Date(Date.now()-60_000).toISOString();
  const byte={id:'123:plot-byte',broadcasterId:'123',predictionId:'plot-byte',title:'Who wins the next fight?',twitchStatus:phase,chainStatus:phase,winnerId,closesAt,streamerFee:null,asset:{id:'usdc',symbol:'USDC',decimals:6},options:[{id:'0',label:'Sí',stake:'1000000'},{id:'1',label:'No',stake:'250000'}]};
  const plot={id:'123:plot-points',broadcasterId:'123',predictionId:'plot-points',title:'First blood before 5 minutes?',twitchStatus:'open',chainStatus:'open',winnerId:null,closesAt,streamerFee:null,options:[{id:'0',label:'Yes',stake:'100'},{id:'1',label:'No',stake:null}]};
  return r.fulfill({json:{markets:[byte,plot]}});
 });
 await page.route('**/api/plot/manage/action',r=>{
  const body=r.request().postDataJSON() as {action:string;winner?:string};
  if(body.action==='lock')phase='locked';
  if(body.action==='resolve'){phase='resolved';winnerId=body.winner??null;}
  return r.fulfill({json:{ok:true}});
 });
 for(const [width,height] of [[360,800],[320,740]] as const){
  phase='open';winnerId=null;
  await page.setViewportSize({width,height});
  await page.goto('/manager-harness');
  const byte=page.getByRole('article',{name:/Who wins the next fight\?/}),plot=page.getByRole('article',{name:/First blood/});
  // Open: Byte pools in USDC, the PLOT market as before.
  await expect(byte.getByText('1 USDC',{exact:true})).toBeVisible();
  await expect(byte.getByText('0.25 USDC',{exact:true})).toBeVisible();
  await expect(plot.getByText('100 PLOT',{exact:true})).toBeVisible();
  await expect(byte).not.toContainText('PLOT');
  const close=byte.getByRole('button',{name:'Close bets'});
  await minHeight([close,...await byte.locator('.phone-manager-chain-option').all()]);
  await noOverflow(page);
  // Bets closed: the winner radios carry the USDC pools.
  await close.click();
  const picker=byte.getByRole('radiogroup',{name:'Pick the winning result'});
  await expect(picker.locator('label',{hasText:'Sí'})).toContainText('1 USDC');
  await expect(picker.locator('label',{hasText:'No'})).toContainText('0.25 USDC');
  await expect(byte).not.toContainText('PLOT');
  await picker.getByRole('radio',{name:'Sí'}).check();
  const confirm=byte.getByRole('button',{name:'Confirm winner'});
  await minHeight([confirm,byte.getByRole('button',{name:'Cancel and refund'}),...await picker.locator('label').all()]);
  await noOverflow(page);
  // Resolved: the result labels keep the amounts in USDC.
  await confirm.click();
  const result=byte.getByRole('list',{name:'Market result'});
  await expect(result).toContainText('Winner · 1 USDC');
  await expect(result).toContainText('Lost · 0.25 USDC');
  await expect(byte).not.toContainText('PLOT');
  await minHeight(await result.getByRole('listitem').all());
  await noOverflow(page);
  await page.screenshot({path:`test-results/issue/byte-streamer-console-${width}.png`,fullPage:true,animations:'disabled'});
 }
});
