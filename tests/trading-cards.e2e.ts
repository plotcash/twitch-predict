import {test,expect,type Page} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';

const OUT='test-results/issue-184';
const FIVE=300_000,MINUTE=60_000;
test.use({timezoneId:'America/Buenos_Aires'});

const noOverflow=(page:Page)=>page.locator('.phone-content').evaluate(node=>node.scrollWidth-node.clientWidth);
const utc=(at:number)=>new Date(at).toISOString().slice(11,16);

/**
 * #184 at 360 px with sample data: an automatic SOL market is open (badge, rule, window in UTC and local time,
 * threshold, when the reference price is taken, the #183 history and the CoinGecko attribution), then resolves
 * (both prices with time and source, the series link, the market result apart from the viewer's bet, payout and net)
 * and a second one is canceled with its reason and the refund. Nothing is written. The account stub answers every
 * provider lane with the same position, so a receipt can show twice: the first one is checked.
 */
test('a trading market reads well open, resolved and canceled at 360 and 320 px',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 const wallet=Keypair.generate().publicKey.toBase58();
 const windowStart=Math.ceil(Date.now()/FIVE)*FIVE+10*MINUTE,windowEnd=windowStart+15*MINUTE;
 const asset={kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'};
 const trading={asset,template:'direction',rule:'close_above_open',windowStart:new Date(windowStart).toISOString(),windowEnd:new Date(windowEnd).toISOString(),thresholdPct:null,source:'coingecko_market_chart',evidence:null as null|Record<string,unknown>};
 const evidence=(extra:Record<string,unknown>)=>({template:'direction',rule:'close_above_open',window:{start:windowStart,end:windowEnd},source:'coingecko_market_chart',asset,request:{endpoint:'/coins/solana/market_chart/range',params:{vs_currency:'usd'}},
  points:[{at:windowStart,price:59.55,source:'coingecko_market_chart'},{at:windowEnd,price:59.42,source:'coingecko_market_chart'}],fetchedAt:new Date(windowEnd+6*MINUTE).toISOString(),decidedAt:new Date(windowEnd+6*MINUTE).toISOString(),...extra});
 const title=`Will SOL close above its ${utc(windowStart)} UTC price at ${utc(windowEnd)} UTC?`;
 const base={id:'trader_tv:plot-trading-1',broadcasterId:'trader_tv',broadcasterLogin:'trader_tv',broadcasterName:'Trader TV',predictionId:'plot-trading-1',marketIdentity:'c'.repeat(64),title,gameId:null,gameName:null,
  options:[{id:'0',label:'Yes, higher',optionIndex:0,stake:'300'},{id:'1',label:'No, same or lower',optionIndex:1,stake:'200'}],twitchStatus:'open',chainStatus:'open',winnerId:null as string|null,treasuryBps:200,streamerBps:200,streamerFee:null as string|null,treasuryFee:null as string|null,
  closesAt:new Date(windowStart-2*MINUTE).toISOString(),timeoutAt:new Date(windowEnd+86_400_000).toISOString(),trading};
 let markets:unknown[]=[base];
 let positions=[{marketId:base.id,optionId:'1',optionIndex:1,sequence:'1',stake:'100',payout:null as string|null,claimed:false,chainStatus:'open'}];
 const context={login:'trader_tv',displayName:'Trader TV',assetUpdatedAt:null,context:{asset,fetchedAt:new Date().toISOString(),stale:false,priceUsd:59.5,change1hPct:0.4,change24hPct:-1.2,sparkline:null,volume24hUsd:null,marketCapUsd:null,marketCapRank:5,onchain:null,
  moves:{text:'In the last 24 h, SOL moved more than 0.2% in 15 min in 5 of every 10 windows',windowMinutes:15,thresholdPct:0.2,frequency:0.5,samples:280,hours:24},phrases:[],checks:[],links:{coingecko:'https://www.coingecko.com/en/coins/solana',geckoterminal:null},attribution:{coingecko:true,geckoterminal:false},missing:[]}};
 const writes:string[]=[];page.on('request',request=>{if(request.method()!=='GET'&&!request.url().includes('/api/plot/v1/'))writes.push(request.url());});
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route('**/api/plot/v1/**',route=>route.fulfill({json:new URL(route.request().url()).pathname.endsWith('/account')?{wallet,balance:'900',readStatus:'finalized',positions}:{markets}}));
 await page.route('**/api/trading/*/context',route=>route.fulfill({json:context}));
 await page.setViewportSize({width:360,height:800});
 await page.goto(`/plot-test-harness?wallet=${wallet}`);

 // Open: what it predicts and when it is decided.
 const card=page.locator('.phone-market',{hasText:title});
 await expect(card.getByRole('img',{name:'SOL price market · Higher or lower'})).toBeVisible();
 const info=card.getByRole('region',{name:'How this market is decided'});
 await expect(info).toContainText(`Yes wins if SOL is higher at ${utc(windowEnd)} UTC than at ${utc(windowStart)} UTC.`);
 await expect(info).toContainText(`The reference price is taken at ${utc(windowStart)} UTC.`);
 const local=(at:number)=>new Date(at).toLocaleTimeString('en-GB',{timeZone:'America/Buenos_Aires',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 await expect(info).toContainText(`${utc(windowStart)}–${utc(windowEnd)} UTC${local(windowStart)}–${local(windowEnd)} your time`);
 await expect(info).toContainText('Above the');
 await expect(info).toContainText('A tie is No.');
 await expect(info).toContainText('In the last 24 h, SOL moved more than 0.2% in 15 min in 5 of every 10 windows. Past data, not advice.');
 await expect(info.getByRole('link',{name:'CoinGecko'})).toHaveAttribute('href','https://www.coingecko.com');
 for(const width of [320,360]){
  await page.setViewportSize({width,height:1100});
  expect(await noOverflow(page)).toBe(0);
  await card.screenshot({path:`${OUT}/open-${width}.png`});
 }
 await page.setViewportSize({width:360,height:800});
 await page.getByRole('button',{name:'My bets'}).click();
 const receipt=page.getByRole('group',{name:`Your bet on ${title}`}).first();
 await expect(receipt).toContainText(`Decided after${utc(windowEnd)} UTC`);
 await expect(receipt).toContainText('Bet100 PLOT');

 // Resolved: No wins (59.42 USD is not above 59.55 USD). The viewer bet 100 PLOT on No and gets 166 PLOT back.
 markets=[{...base,twitchStatus:'resolved',chainStatus:'resolved',winnerId:'1',streamerFee:'10',treasuryFee:'10',trading:{...trading,evidence:evidence({changePct:-0.218304,side:'no'})}}];
 positions=[{...positions[0],payout:'166',claimed:true,chainStatus:'resolved'}];
 await page.reload();
 await page.getByRole('button',{name:'My bets'}).click();
 const resolution=page.getByRole('article',{name:`Resolution of ${title}`}).first();
 await expect(resolution.locator('.resolution-outcome.winner')).toContainText('No, same or lowerWon');
 await expect(resolution.locator('.resolution-outcome.loser')).toContainText('Yes, higherLost');
 const prices=resolution.getByRole('region',{name:'Price data that decided this market'});
 await expect(prices).toContainText(`Start price${utc(windowStart)} UTC$59.55 USDCoinGecko`);
 await expect(prices).toContainText(`End price${utc(windowEnd)} UTC$59.42 USDCoinGecko`);
 await expect(prices).toContainText('ChangeDown 0.22%');
 await expect(prices.getByRole('link',{name:/See the price chart on CoinGecko/})).toHaveAttribute('href','https://www.coingecko.com/en/coins/solana');
 await expect(prices).toContainText('Price data provided by CoinGecko');
 const personal=resolution.getByRole('region',{name:'Your result'});
 await expect(personal).toContainText('Your net profit');
 await expect(personal).toContainText('+66 PLOT');
 await expect(resolution.locator('.resolution-receipt')).toContainText('Your bet100 PLOTTotal payout (includes stake)166 PLOTNet+66 PLOT');
 for(const width of [320,360]){
  await page.setViewportSize({width,height:1500});
  expect(await noOverflow(page)).toBe(0);
  await resolution.screenshot({path:`${OUT}/resolved-${width}.png`});
 }

 // Canceled: the end price never arrived, so every bet goes back.
 markets=[{...base,twitchStatus:'canceled',chainStatus:'canceled',trading:{...trading,evidence:evidence({points:[{at:windowStart,price:59.55,source:'coingecko_market_chart'}],cancelReason:'missing_point'})}}];
 positions=[{...positions[0],payout:'100',claimed:true,chainStatus:'canceled'}];
 await page.setViewportSize({width:360,height:1500});
 await page.reload();
 await page.getByRole('button',{name:'My bets'}).click();
 await expect(resolution).toContainText('Canceled because the source never published one of the two prices. Every bet was refunded.');
 await expect(resolution).toContainText(`End price${utc(windowEnd)} UTCNot published`);
 await expect(resolution.locator('.resolution-receipt')).toContainText('Your bet100 PLOTTotal payout (refund)100 PLOTNet0 PLOT');
 expect(await noOverflow(page)).toBe(0);
 await resolution.screenshot({path:`${OUT}/canceled-360.png`});
 for(const target of await page.locator('.trading-series-link').all())expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
 expect(writes).toEqual([]);expect(errors).toEqual([]);
});
