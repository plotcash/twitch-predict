import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';

test('the feed is grouped by game, searched by game and filtered with one tap',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58();
 const market=(id:string,login:string,title:string,gameId:string|null,gameName:string|null)=>({id:`${login}:${id}`,broadcasterId:login,broadcasterLogin:login,predictionId:id,marketIdentity:id.repeat(64),title,gameId,gameName,options:[{id:'yes',label:'Yes',optionIndex:0,stake:'60'},{id:'no',label:'No',optionIndex:1,stake:'40'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'});
 let markets=[market('1','alpha','Wins the round?','516575','VALORANT'),market('2','beta','Wins the next ranked?','21779','League of Legends'),market('3','gamma','Ends before ten?',null,null),market('4','alpha','Over 5.5 kills?','21779','League of Legends'),market('5','delta','Finds the diamond?','27471','Minecraft')];
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',route=>route.fulfill({json:new URL(route.request().url()).pathname.endsWith('/account')?{wallet,balance:'1000',readStatus:'finalized',positions:[]}:{markets}}));
 await page.setViewportSize({width:360,height:740});
 await page.goto(`/plot-test-harness?wallet=${wallet}`);
 const filter=page.getByRole('group',{name:'Filter by game'}),chip=(name:string)=>filter.getByRole('button',{name});
 const headings=page.locator('.phone-feed h2'),search=page.getByRole('textbox',{name:'Search streamers or games'});

 await expect(headings).toHaveText(['League of Legends','Wins the next ranked?','Over 5.5 kills?','Minecraft','Finds the diamond?','VALORANT','Wins the round?','Other','Ends before ten?']);
 await expect(filter.getByRole('button')).toHaveText(['All games 5','League of Legends 2','Minecraft 1','VALORANT 1','Other 1']);
 for(const width of [320,360,768,1440]){
  await page.setViewportSize({width,height:740});
  expect(await page.locator('.phone-content').evaluate(node=>node.scrollWidth-node.clientWidth)).toBe(0);
  for(const box of await filter.getByRole('button').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height)))expect(box).toBeGreaterThanOrEqual(44);
  await page.screenshot({path:test.info().outputPath(`games-${width}.png`)});
 }
 await page.setViewportSize({width:360,height:740});

 await search.fill('lol');
 await expect(headings).toHaveText(['League of Legends','Wins the next ranked?','Over 5.5 kills?']);
 await search.fill('alpha');
 await expect(headings).toHaveText(['League of Legends','Over 5.5 kills?','VALORANT','Wins the round?']);
 await chip('VALORANT').click();
 await expect(chip('VALORANT')).toHaveAttribute('aria-pressed','true');
 await expect(headings).toHaveText(['Wins the round?']);
 await page.screenshot({path:test.info().outputPath('games-filtered.png')});

 // The chosen game keeps its chip when its last market closes, and there is a way back.
 markets=markets.filter(m=>m.gameName!=='VALORANT');
 await expect(page.getByText('No open markets for “alpha” in VALORANT.')).toBeVisible({timeout:15000});
 await expect(chip('VALORANT')).toHaveText('VALORANT 0');
 await page.getByRole('button',{name:'See all markets'}).click();
 await expect(search).toHaveValue('');
 await expect(page.locator('.phone-market')).toHaveCount(4);
 await page.getByRole('button',{name:'My bets',exact:true}).click();
 await expect(filter).toHaveCount(0);
});
