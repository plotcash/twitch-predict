import {readdir} from 'node:fs/promises';
import {test,expect} from '@playwright/test';
import {IMMUTABLE,REVALIDATE} from '../src/cloud/static-cache.js';

const cache=(headers:Record<string,string>)=>headers['cache-control'];

test('a missing hashed name is 404 without immutable',async({request})=>{
 for(const path of ['/fonts/inter.000000000000.woff2','/chunks/missing-ABCDEFGH.js','/landing.000000000000.js']){
  const response=await request.get(path);
  expect(response.status(),path).toBe(404);
  expect(cache(response.headers()),path).toBe('no-store');
 }
});

test('unhashed paths still exist and revalidate',async({request})=>{
 for(const path of ['/landing.js','/mobile-app.js','/points-ui.css','/fonts/inter.woff2','/brand/plot-logo.webp','/landing.js?v=viejo','/points-ui.css?v=0123456789ab','/brand/plot-logo.webp?v=english-1']){
  const response=await request.get(path);
  expect(response.status(),path).toBe(200);
  expect(cache(response.headers()),path).toBe(REVALIDATE);
 }
});

test('html routes revalidate and api keeps no-store',async({request})=>{
 for(const path of ['/','/app','/landing','/privacy.html','/overlay/twitch/fixture_streamer','/operador/lol']){
  const response=await request.get(path);
  expect(response.status(),path).toBe(200);
  expect(cache(response.headers()),path).toBe(REVALIDATE);
 }
 expect(cache((await request.get('/api/health')).headers())).toBe('no-store');
 expect(cache((await request.get('/api/nope')).headers())).toBe('no-store');
 // A conditional request must carry the policy too (the 304 is what a repeat visit receives).
 const first=await request.get('/app'),etag=first.headers().etag;
 expect(etag).toBeTruthy();
 const again=await request.get('/app',{headers:{'if-none-match':etag}});
 expect(again.status()).toBe(304);
 expect(cache(again.headers())).toBe(REVALIDATE);
});

test('an existing hashed name is immutable',async({request})=>{
 // esbuild names every chunk after its content: that is the hashed name that exists in any build.
 const chunks=(await readdir('dist/web/chunks')).filter(name=>name.endsWith('.js'));
 expect(chunks.length).toBeGreaterThan(0);
 for(const name of chunks.slice(0,5)){
  const response=await request.get(`/chunks/${name}`);
  expect(response.status(),name).toBe(200);
  expect(cache(response.headers()),name).toBe(IMMUTABLE);
 }
});

test('the redirects of the static pages revalidate too',async({request})=>{
 for(const [path,location] of [['/onboarding','/app'],['/s/twitch/fixture_streamer','/app?channel=fixture_streamer#markets'],['/join/twitch/fixture_streamer','/app?channel=fixture_streamer#markets'],['/wallet.html','/app#balance'],['/byte','/app']] as const){
  const response=await request.get(path,{maxRedirects:0});
  expect(response.status(),path).toBe(302);
  expect(response.headers().location,path).toBe(location);
  expect(cache(response.headers()),path).toBe(REVALIDATE);
 }
 const invalid=await request.get('/s/twitch/bad-!',{maxRedirects:0});
 expect(invalid.status()).toBe(404);
 expect(cache(invalid.headers())).toBe(REVALIDATE);
});

test('live and downloads keep no-store',async({request})=>{
 const live=await request.get('/live');
 expect(live.status()).toBe(200);
 expect(cache(live.headers())).toBe('no-store');
 const download=await request.get('/downloads/missing.zip');
 expect(download.status()).toBe(404);
 expect(cache(download.headers())).toBe('no-store');
});
