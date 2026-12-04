import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {Database} from '../src/cloud/database.js';
import {cloudApp} from '../src/cloud/app.js';
import {analyticsFromEnv} from '../src/cloud/analytics.js';
import {fixtureProvider} from './fixtures/provider.js';

test.use({viewport:{width:360,height:780}});

test('a shared link reports the visit without its URL, and works the same when events are blocked',async({page})=>{
 const events:{event:string;anonymousId:string;properties:Record<string,unknown>}[]=[];
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/events')events.push(request.postDataJSON());});
 await page.goto('/app?channel=fixture_streamer#markets');
 await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
 await expect.poll(()=>events.length).toBe(1);
 expect(events[0]).toMatchObject({event:'app_opened',properties:{entry:'shared_channel',channel:'fixture_streamer',signed_in:false}});
 expect(JSON.stringify(events)).not.toContain('http');
 await page.reload();await expect.poll(()=>events.length).toBe(2);
 expect(events[1].anonymousId).toBe(events[0].anonymousId);
 // Returning from a provider is not a new visit, and its ticket stays here.
 await page.goto('/app?twitch_error=canceled');await expect(page.getByText('You canceled the Twitch connection.')).toBeVisible();
 expect(events).toHaveLength(2);

 const problems:string[]=[];page.on('pageerror',error=>problems.push(error.message));
 await page.route('**/api/events',route=>route.abort());
 await page.goto('/');await page.getByRole('textbox',{name:'Join the waitlist'}).fill(`blocked-${Date.now()}@example.com`);
 await page.getByRole('button',{name:'Join the waitlist'}).click();
 await expect(page.getByText('You’re on the list.',{exact:false})).toBeVisible();
 expect(problems).toEqual([]);
});

test('Global Privacy Control sends no browser events',async({page})=>{
 let events=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/events')events++;});
 await page.addInitScript(()=>Object.defineProperty(navigator,'globalPrivacyControl',{value:true}));
 await page.goto('/app');await expect(page.getByRole('button',{name:'Continue with Phantom'})).toBeVisible();
 expect(events).toBe(0);expect(await page.evaluate(()=>sessionStorage.getItem('plotVisit'))).toBeNull();
});

test('an event travels from the browser to the PostHog endpoint',async({page})=>{
 const batches:{api_key:string;batch:{event:string;properties:Record<string,unknown>}[]}[]=[];
 const posthog=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk).on('end',()=>{if(req.url==='/batch/')batches.push(JSON.parse(body));res.end('{"status":1}');});}).listen(0,'127.0.0.1');
 await new Promise(resolve=>posthog.once('listening',resolve));
 const database=new Database(process.env.PLOT_TEST_DATABASE_URL!,`analytics-e2e-${Date.now()}`,{env:{}});await database.migrate();
 const analytics=analyticsFromEnv({POSTHOG_KEY:'phc_e2e',POSTHOG_HOST:`http://127.0.0.1:${(posthog.address() as AddressInfo).port}`});
 // The origin is only known once a port is free.
 const probe=createServer().listen(0,'127.0.0.1');await new Promise(resolve=>probe.once('listening',resolve));
 const port=(probe.address() as AddressInfo).port;await new Promise(resolve=>probe.close(resolve));
 const origin=`http://127.0.0.1:${port}`;
 const server=cloudApp(database,{AUTH_ORIGIN:origin,DATABASE_URL:process.env.PLOT_TEST_DATABASE_URL,PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web'},fixtureProvider(),{analytics}).listen(port,'127.0.0.1');
 try{
  const answered=page.waitForResponse(response=>response.url()===`${origin}/api/events`);
  await page.goto(origin);expect((await answered).status()).toBe(204);
  await analytics.flush();
  expect(batches).toHaveLength(1);expect(batches[0].api_key).toBe('phc_e2e');
  expect(batches[0].batch[0]).toMatchObject({event:'landing_viewed',properties:{source:'web',$geoip_disable:true,$process_person_profile:false}});
 }finally{
  await page.goto('about:blank');server.closeAllConnections();await new Promise(resolve=>server.close(resolve));posthog.closeAllConnections();posthog.close();
  await database.query('DELETE FROM plot_private.request_limits WHERE namespace=$1',[database.namespace]);await database.close();
 }
});
