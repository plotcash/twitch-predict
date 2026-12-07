import {chromium} from '@playwright/test';
import {profileDir,type LiveRole} from '../tests/live/profiles.js';
// Opens the live suite's persistent profiles so you can sign in once; close the windows when done.
// `counter` is the Byte flow's counterparty: a second Plot viewer account. Skip it with PLOT_LIVE_LOGIN_ROLES=streamer,viewer.
const base=(process.env.PLOT_LIVE_URL??'https://plot.cash').replace(/\/$/,'');
const all:LiveRole[]=['streamer','viewer','counter'];
const roles=process.env.PLOT_LIVE_LOGIN_ROLES?process.env.PLOT_LIVE_LOGIN_ROLES.split(',').map(r=>r.trim()).filter((r):r is LiveRole=>all.includes(r as LiveRole)):all;
const contexts=await Promise.all(roles.map(async role=>{
 const context=await chromium.launchPersistentContext(profileDir(role),{headless:false,viewport:{width:390,height:844}});
 const page=context.pages()[0]??await context.newPage();await page.goto(`${base}/app`);
 await page.evaluate(r=>{document.title=`[${r}] ${document.title}`;},role);
 console.log(`${role}: profile ${profileDir(role)}`);
 return new Promise<void>(resolve=>context.on('close',()=>resolve()));
}));
console.log('Sign in as the streamer, the viewer and (for the Byte flow) a second viewer account in [counter], with email sign-in, then close the windows.');
await Promise.all(contexts);
