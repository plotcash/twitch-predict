import {test,expect,type Page} from '@playwright/test';

const wallet='11111111111111111111111111111112';
const market=(id:string,login:string,title:string)=>({id:`1:${id}`,broadcasterId:'1',broadcasterLogin:login,broadcasterName:login,predictionId:id,marketIdentity:id.repeat(64).slice(0,64),title,options:[{id:'yes',label:'Yes',optionIndex:0,stake:'60'},{id:'no',label:'No',optionIndex:1,stake:'40'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z'});
const markets=[market('a','streamera','Will A win this round?'),market('b','streamerb','Will B win this round?')];
const photo=(login:string)=>`https://static-cdn.jtvnw.net/jtv_user_pictures/${login}.png`;
// 1×1 transparent PNG.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=','base64');

/** A signed-in viewer with two markets of two streamers, whose avatar answer waits for the returned function. */
async function feed(page:Page){
 let release!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve;});
 const asked:string[][]=[];
 await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet,name:'Fixture',balance:0,bets:[],streamerChannels:[]}}));
 await page.route('**/api/plot/v1/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/config'))return route.fulfill({json:{id:'solana-devnet',network:'devnet',execution:'solana',asset:{id:'PLOT',symbol:'PLOT',decimals:0},program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'}});
  if(path.endsWith('/account'))return route.fulfill({json:{wallet,balance:'3000',readStatus:'finalized',positions:[]}});
  if(path.endsWith('/markets'))return route.fulfill({json:{markets}});
  return route.fulfill({json:{packages:[]}});
 });
 await page.route('**/api/twitch/avatars?**',async route=>{
  const logins=new URL(route.request().url()).searchParams.get('logins')!.split(',');
  asked.push(logins);
  await waiting;
  return route.fulfill({json:{avatars:Object.fromEntries(logins.map(login=>[login,photo(login)]))}});
 });
 await page.route('https://static-cdn.jtvnw.net/**',route=>route.fulfill({contentType:'image/png',body:png}));
 return {release,asked};
}

for(const width of [360,320])test(`a card that mounts again while its avatar is being fetched waits for the same answer (${width}px)`,async({page})=>{
 await page.setViewportSize({width,height:740});
 const {release,asked}=await feed(page);
 await page.goto('/app#markets');
 const cardA=()=>page.locator('.phone-market').filter({hasText:'Will A win this round?'});
 await expect(cardA()).toBeVisible();
 await expect.poll(()=>asked.length).toBe(1);
 // Searching for B unmounts A's card; clearing the search mounts it again while the first request is still open.
 const search=page.getByRole('textbox',{name:'Search streamers or games'});
 await search.fill('streamerb');
 await expect(cardA()).toHaveCount(0);
 await search.fill('');
 await expect(cardA()).toBeVisible();
 // No second request for logins already asked for: the card waits for the first answer.
 await page.waitForTimeout(300);
 expect(asked).toEqual([['streamera','streamerb']]);
 release();
 await expect(cardA().locator('.streamer-avatar[data-photo] img')).toHaveAttribute('src',photo('streamera'));
 await expect(page.locator('.phone-market').filter({hasText:'Will B win this round?'}).locator('.streamer-avatar[data-photo] img')).toHaveAttribute('src',photo('streamerb'));
 expect(asked).toHaveLength(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
});
