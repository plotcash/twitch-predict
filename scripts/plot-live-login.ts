import {chromium} from '@playwright/test';
import {profileDir} from '../tests/live/profiles.js';
// Opens the live suite's two persistent profiles so you can sign in once; close both windows when done.
const base=(process.env.PLOT_LIVE_URL??'https://plot.cash').replace(/\/$/,'');
const contexts=await Promise.all((['streamer','viewer'] as const).map(async role=>{
 const context=await chromium.launchPersistentContext(profileDir(role),{headless:false,viewport:{width:390,height:844}});
 const page=context.pages()[0]??await context.newPage();await page.goto(`${base}/app`);
 await page.evaluate(r=>{document.title=`[${r}] ${document.title}`;},role);
 console.log(`${role}: profile ${profileDir(role)}`);
 return new Promise<void>(resolve=>context.on('close',()=>resolve()));
}));
console.log('Sign in as the streamer in one window and as the viewer in the other, then close both.');
await Promise.all(contexts);
