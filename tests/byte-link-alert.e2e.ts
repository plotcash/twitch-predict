import {expect,test} from '@playwright/test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {Keypair} from '@solana/web3.js';
import {cloudApp} from '../src/cloud/app.js';
import {reconcileTwitchMarket} from '../src/cloud/plot/twitch.js';
import {BytePartnerClient} from '../src/markets/byte/partner-client.js';
import {byteLifecycle,type ByteLifecycleDeps} from '../src/markets/byte/lifecycle.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

test('the operator sees a Byte market refused by the partner limit until a retry links it',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async database=>{
  const fixture=byteFixture({marketLimit:1,keepsRefusedKeys:true});
  const clock={now:Date.now()};
  const lifecycle=byteLifecycle({database,partner:new BytePartnerClient({key:fixture.key,fetch:fixture.fetch,now:()=>clock.now}),
   connection:fixture.connection as unknown as ByteLifecycleDeps['connection'],alert:()=>{},now:()=>clock.now});
  const wallet=Keypair.generate().publicKey.toBase58();
  const insert=(prediction:string,title:string)=>database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,broadcaster_login)
   VALUES($1,'b1',$2,$3,'["o1","o2"]',$4,$5,$6,'{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet','raidergo')`,
  [database.namespace,prediction,wallet,new Date(clock.now+900_000),new Date(clock.now+4_500_000),title]);
  const cycle=async(prediction:string)=>{
   const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,prediction]);
   return reconcileTwitchMarket(database.pool,database.namespace,lifecycle,rows[0] as Parameters<typeof reconcileTwitchMarket>[3],clock.now).catch(error=>error as Error);
  };
  await insert('manual','Will the next dragon be ours?');
  expect(await cycle('manual')).toBe('submitted');
  await insert('lol-win','Will RaiderGO win their next LoL ranked game after close?');
  expect(await cycle('lol-win')).toMatchObject({status:429});

  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request',cloudApp(database,{
   AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',
   PLOT_LOL_CREATION_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-master-password',
  },fixtureProvider()));
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  try{
   await page.setViewportSize({width:360,height:740});
   await page.goto(base+'/operador/lol');
   await page.getByLabel('Contraseña maestra').fill('fixture-master-password');
   await page.getByRole('button',{name:'Entrar'}).click();
   const links=page.getByRole('region',{name:'Vinculación con Byte'});
   await expect(links.getByRole('alert')).toHaveText(/Atención: 1 mercado sin vincular a Byte en las últimas 24 h\. 1 todavía puede vincularse antes del cierre\./);
   await expect(links.getByRole('listitem')).toHaveCount(1);
   await expect(links.getByRole('listitem')).toContainText('@raidergo · Will RaiderGO win their next LoL ranked game after close?');
   await expect(links.getByRole('listitem')).toContainText('Byte rechazó por el tope de mercados del partner (429). Se reintenta cada 2 min hasta el cierre.');
   await expect(links).toBeInViewport();
   await page.screenshot({path:'test-results/issue/byte-link-alert-360.png',fullPage:true});
   await page.setViewportSize({width:320,height:740});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
   await page.screenshot({path:'test-results/issue/byte-link-alert-320.png',fullPage:true});

   // The manual market closes on Byte, which frees the slot; the retry 2 min later sends the new window under a new key.
   fixture.state.markets[0].status='invalid';
   clock.now+=121_000;
   await database.query(`UPDATE plot_private.plot_chain_commands SET sent_at=now()-interval '121 seconds' WHERE namespace=$1 AND prediction='lol-win'`,[database.namespace]);
   expect(await cycle('lol-win')).toBe('submitted');
   expect((await lifecycle.read('b1','lol-win')).phase).toBe('open');

   await page.setViewportSize({width:360,height:740});
   await page.reload();
   await expect(links.getByText('Todos los mercados de las últimas 24 h quedaron vinculados a Byte.')).toBeVisible();
   await expect(links.getByRole('alert')).toHaveCount(0);
   await page.screenshot({path:'test-results/issue/byte-link-alert-linked-360.png',fullPage:true});
   expect(errors).toEqual([]);
  }finally{await new Promise(resolve=>server.close(resolve));}
 });
});
