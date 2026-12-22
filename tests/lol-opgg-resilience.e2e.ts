import {expect,test} from '@playwright/test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import type {LolCreationSources} from '../src/cloud/lol-creation.js';
import {OpggLiveGame} from '../src/lol/opgg-live.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

test('the LoL operator reuses an open OP.GG breaker and verifies again after recovery',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async database=>{
  const started=new Date();
  const rsc=(data:object)=>`<script>self.__next_f.push([1,${JSON.stringify(JSON.stringify({initialResult:{data,fetchedAt:Date.now()}}))}])</script>`;
  const inGame=()=>rsc({
   game_id:'live',created_at:started.toISOString(),game_map:'Mapa',game_type:{game_type:'SOLORANKED'},
   teamsData:{blue:{participants:[{game_name:'Player',tagline:'TAG',champion_name:'Vi',team_key:'blue'}]}},
  });
  let mode:'down'|'unavailable'|'healthy'='down',transportCalls=0;
  const unavailable=()=>rsc({unavailable:true});
  const live=new OpggLiveGame(async()=>{
   transportCalls++;
   if(mode==='down')throw new Error('OP.GG timed out');
   return new Response(mode==='unavailable'?unavailable():inGame(),{status:200,headers:{'content-type':'text/html'}});
  },{failureThreshold:2,cooldownMs:3000,retryDelayMs:0,sleep:async()=>{},timeoutMs:1000});
  const sources:LolCreationSources={
   live,
   stream:{info:async login=>({login,id:'789',displayName:'Resilient',live:true,gameId:'21779'})},
   history:{recentMatches:async()=>[]},
   search:{accounts:async(name,region)=>name==='Player'&&region==='EUW'
    ?{candidates:[{riotId:'Player#TAG',region,level:500,source:'opgg' as const}],page:1,lastPage:1,total:1}
    :{candidates:[],page:1,lastPage:1,total:0}},
   pros:{accountsForTwitch:async()=>[]},
  };
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const app=cloudApp(database,{
   AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',
   PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',PLOT_LOL_CREATION_ENABLED:'true',
   PLOT_LOL_OPERATOR_PASSWORD:'fixture-master-password',PLOT_LOL_MARKET_WALLET:'So11111111111111111111111111111111111111112',
  },fixtureProvider(),{lolSources:sources});
  server.on('request',app);
  const searchForm=page.getByRole('form',{name:'Buscar y verificar un streamer'});
  try{
   await page.setViewportSize({width:360,height:720});
   expect((await page.goto(base+'/operador/lol'))?.status()).toBe(200);
   await page.getByLabel('Contraseña maestra').fill('fixture-master-password');
   await page.getByRole('button',{name:'Entrar'}).click();
   await page.getByLabel('Usuario de Twitch').fill('@resilient');
   await page.getByRole('button',{name:'Buscar streamer'}).click();
   await expect(searchForm.getByRole('status')).toContainText('El lector de nombres no está disponible.');
   await page.getByLabel('Nombre o Riot ID').fill('Player');
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(page.getByRole('checkbox',{name:/Player#TAG.*OP\.GG: no se pudo consultar/})).toBeVisible();
   expect(transportCalls).toBe(2);
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(searchForm.getByRole('status')).toContainText('No pudimos confirmar qué cuenta está jugando en el directo.');
   expect(transportCalls).toBe(2);
   mode='healthy';
   await page.waitForTimeout(3100);
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(page.getByRole('checkbox',{name:/Player#TAG.*OP\.GG: en partida con Vi/})).toBeVisible();
   expect(transportCalls).toBe(3);
   mode='unavailable';
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(page.getByRole('checkbox',{name:/Player#TAG.*OP\.GG: no se pudo consultar/})).toBeVisible();
   expect(transportCalls).toBe(4);
   mode='healthy';
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(page.getByRole('checkbox',{name:/Player#TAG.*OP\.GG: en partida con Vi/})).toBeVisible();
   expect(transportCalls).toBe(5);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
 });
});
