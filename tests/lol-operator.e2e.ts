import {expect,test} from '@playwright/test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import {reconcileTwitchMarkets} from '../src/cloud/plot/twitch.js';
import {LolCreation,type LolCreationSources} from '../src/cloud/lol-creation.js';
import {LOL_REGIONS,type LolMatch} from '../src/lol/opgg-mcp.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

test('the global LoL operator configures automatic creation in the cloud catalog',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async(database,accounts)=>{
  const streamer=await accounts.walletLogin('fixture-wallet');
  await accounts.linkTwitch(streamer.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
  const profile=await accounts.me(streamer.token);
  await database.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true)',[database.namespace,profile.id]);
  let inGame=true,ambiguous=false;
  const prompts:string[][]=[];
  const images:string[]=[];
  const platformWallet='So11111111111111111111111111111111111111112';
  const publishedWallets:string[]=[];
  let downloads=0;
  const retryAttempts:{at:number;previousFrame?:string}[]=[];
  let unwantedRetries=0;
  const freshImage='data:image/jpeg;base64,ZnJlc2g=';
  const searchedRegions:string[]=[];
  const matches:LolMatch[]=Array.from({length:3},(_,index)=>({
   id:String(index),endedAt:new Date(2026,0,1,index),startedAt:new Date(2026,0,1,index-1),
   lengthSeconds:1800,gameType:'SOLORANKED',result:'WIN',champion:'Vi',kills:5,deaths:2,assists:10,
  }));
  const sources:LolCreationSources={
   stream:{info:async login=>({login,id:login==='streamer'?'123':'456',displayName:login==='streamer'?'Streamer':'Other',live:true,gameId:'21779',previewImageUrl:login}),preview:async url=>{
    downloads++;
    return {dataUrl:url==='streamer'?'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7':'data:image/gif;base64,R0lGODlhAQABAIABAAAAAP///yH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='};
   }},
   frames:{capture:async(login,previousFrame)=>{
    if(login!=='retry_streamer'){unwantedRetries++;return null;}
    retryAttempts.push({at:Date.now(),previousFrame});
    return previousFrame?{id:'b'.repeat(64),dataUrl:freshImage}:{id:'a'.repeat(64),dataUrl:'data:image/jpeg;base64,bWlzcw=='};
   }},
   nameReader:{read:async image=>{
    images.push(image);
    if(image===freshImage)return {name:'RetryPlayer',evidence:'En el nuevo fotograma.'};
    return image.includes('AQABAIAA')?{name:'Player',evidence:'Sobre la barra de vida.'}:null;
   }},
   vision:{check:async(image,champions)=>{images.push(image);prompts.push(champions);return {match:true,champion:{value:'Vi',probability:0.9}};}},
   pros:{accountsForTwitch:async channel=>channel==='streamer'?['OFF','ERR','LATE'].map(tag=>({
    riotId:`Player#${tag}`,region:'LAS',level:50,source:'lolpros',
   })):[]},
   search:{accounts:async(name,region)=>{
    searchedRegions.push(region);
    const candidates=name!=='Missing'&&region===(name==='Player'?'EUW':'NA')?[
     {riotId:`${name}#TAG`,region,level:500,source:'opgg' as const},
     {riotId:`${name}#ALT`,region,level:30,source:'opgg' as const,lookalike:'similar'},
    ]:[];
    return {candidates,page:1,lastPage:1,total:candidates.length};
   }},
   live:{status:async(player)=>{
    if(player.tagLine==='ERR')throw new Error('OP.GG unavailable');
    if(!inGame||player.tagLine==='OFF'||player.tagLine==='LATE'&&!ambiguous)return {inGame:false,fetchedAt:new Date()};
    return {inGame:true,fetchedAt:new Date(),game:{
    id:'live-fixture',startedAt:new Date(),gameType:'SOLORANKED',map:'Rift',
    participants:[{gameName:player.gameName,tagLine:player.tagLine,champion:player.tagLine==='ALT'&&!ambiguous?'Jinx':'Vi',team:'BLUE'}],
   }};}},
   history:{recentMatches:async()=>matches},
  };
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sent=new Set<string>();
  const baseProvider=fixtureProvider();
  const provider=fixtureProvider({
   config:{...baseProvider.config,id:'solana-devnet'},
   marketView:async(_id,prediction)=>{
    if(!sent.has(prediction))throw new Error('Market pending');
    return {chainStatus:'open',options:[{id:'0',optionIndex:0,stake:'0'},{id:'1',optionIndex:1,stake:'0'}],streamerBps:100,treasuryBps:100,streamerFee:null,treasuryFee:null};
   },
   lifecycle:{
   ...baseProvider.lifecycle,
   exists:async(_broadcaster,prediction)=>sent.has(prediction),
   create:async({prediction,wallet})=>{publishedWallets.push(wallet);sent.add(prediction);return `fixture-${prediction}`;},
  }});
  const app=cloudApp(database,{
   AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',
   PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet',PLOT_LOL_CREATION_ENABLED:'true',
   PLOT_LOL_OPERATOR_PASSWORD:'fixture-master-password',PLOT_LOL_MARKET_WALLET:platformWallet,
  },provider,{lolSources:sources});
  server.on('request',app);
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  try{
   expect((await page.request.get(base+'/api/lol/channels',{headers:{Authorization:`Bearer ${streamer.token}`}})).status()).toBe(401);
   await page.setViewportSize({width:320,height:720});
   expect((await page.goto(base+'/operador/lol'))?.status()).toBe(200);
   await expect(page.getByLabel('Contraseña maestra')).toBeVisible();
   await page.getByLabel('Contraseña maestra').fill('wrong');
   await page.getByRole('button',{name:'Entrar'}).click();
   await expect(page.getByRole('alert')).toHaveText('Contraseña incorrecta.');
   await page.getByLabel('Contraseña maestra').fill('fixture-master-password');
   await page.getByRole('button',{name:'Entrar'}).click();
   await page.getByLabel('Usuario de Twitch').fill('@other_streamer');
   await expect(page.getByLabel('Nombre o Riot ID')).toHaveCount(0);
   await page.getByRole('button',{name:'Buscar streamer'}).click();
   const searchForm=page.getByRole('form',{name:'Buscar y verificar un streamer'});
   const feedback=searchForm.getByRole('status');
   await expect(feedback).toContainText('Todavía no pudimos leer el nombre de LoL de @other_streamer.');
   await expect(feedback).toBeInViewport();
   await page.getByRole('button',{name:'Ingresar nombre a mano'}).click();
   await expect(feedback).toContainText('Búsqueda detenida.');
   await page.getByLabel('Nombre o Riot ID').fill('Missing');
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(feedback).toHaveText('No encontramos cuentas en OP.GG para ese nombre.');
   await page.getByLabel('Nombre o Riot ID').fill('Other#TAG');
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(page.getByText('Coincidencia con Gemini: Other#TAG · Vi')).toBeVisible();
   await expect(page.getByLabel('Canal de Twitch')).toHaveValue('other_streamer');
   await expect(page.getByRole('checkbox',{name:/Other#TAG/})).toBeChecked();
   await page.getByRole('button',{name:'Guardar configuración'}).click();
   await expect(page.locator('main > [role=status]')).toHaveText('Configuración guardada.');
   await expect(page.getByRole('button',{name:'Crear mercados ahora'})).toBeEnabled();
   await page.getByRole('button',{name:'Crear mercados ahora'}).click();
   await expect(page.locator('main > [role=status]')).toContainText('Hay una cuenta en partida');
   await page.getByLabel('Usuario de Twitch').fill('retry_streamer');
   const initialRetrySearch=Date.now();
   await page.getByRole('button',{name:'Buscar streamer'}).click();
   await expect(feedback).toContainText('Buscando otro fotograma');
   await expect(page.getByText('Coincidencia con Gemini: RetryPlayer#TAG · Vi')).toBeVisible({timeout:14000});
   expect(retryAttempts.map(attempt=>attempt.previousFrame)).toEqual([undefined,'a'.repeat(64)]);
   expect(retryAttempts[0].at-initialRetrySearch).toBeGreaterThanOrEqual(4900);
   expect(retryAttempts[1].at-retryAttempts[0].at).toBeGreaterThanOrEqual(4900);
   expect(images.slice(-2)).toEqual([freshImage,freshImage]);
   expect(unwantedRetries).toBe(0);
   await expect(page.getByRole('button',{name:'Ingresar nombre a mano'})).toHaveCount(0);
   await page.reload();
   await expect(page.getByRole('option',{name:'Other · @other_streamer'})).toHaveCount(1);
   const framesBefore=downloads;
   searchedRegions.length=0;
   await page.getByLabel('Canal de Twitch').selectOption('streamer');
   await expect(page.getByText('Coincidencia con Gemini: Player#TAG · Vi')).toBeVisible();
   await expect(page.getByRole('checkbox',{name:/Player#TAG · EUW/})).toBeChecked();
   await expect(page.getByLabel('Región',{exact:true})).toHaveCount(0);
   await expect(page.getByLabel('Nombre o Riot ID')).toHaveCount(0);
   await expect(page.getByRole('button',{name:'Comprobar en vivo'})).toHaveCount(0);
   expect(new Set(searchedRegions)).toEqual(new Set(LOL_REGIONS));
   expect(downloads-framesBefore).toBe(1);
   expect(images.slice(-2)[0]).toBe(images.slice(-2)[1]);
   await page.getByRole('checkbox',{name:/Player#TAG/}).uncheck();
   ambiguous=true;
   await page.getByRole('button',{name:'Buscar streamer'}).click();
   await expect(page.getByText('Coincidencia ambigua: varias cuentas juegan con Vi.')).toBeVisible();
   await expect(page.getByRole('checkbox',{name:/Player#TAG/})).not.toBeChecked();
   ambiguous=false;
   await page.getByLabel('Nombre o Riot ID').fill('Player');
   await page.getByRole('button',{name:'Usar nombre ingresado'}).click();
   await expect(page.getByText('Coincidencia con Gemini: Player#TAG · Vi')).toBeVisible();
   await expect(page.getByRole('checkbox',{name:/Player#TAG/})).toBeChecked();
   await expect(page.getByRole('checkbox',{name:/Player#LATE/})).not.toBeChecked();
   expect(prompts).toContainEqual(['Vi','Jinx']);
   await expect(page.getByRole('checkbox',{name:/Player#ERR.*no se pudo consultar/})).toBeVisible();
   await expect(page.getByRole('checkbox',{name:/Player#OFF.*fuera de partida/})).toBeVisible();
   await page.getByRole('checkbox',{name:'Crear mercados automáticamente'}).check();
   await page.getByRole('button',{name:'Guardar configuración'}).click();
   await expect(page.locator('main > [role=status]')).toHaveText('Configuración guardada.');

   const canRun=async()=>true;
   await new LolCreation(database,sources).tick(canRun);
   expect((await (await page.request.get(base+'/api/plot/v1/markets')).json()).markets).toHaveLength(0);
   inGame=false;
   await Promise.all([new LolCreation(database,sources).tick(canRun),new LolCreation(database,sources).tick(canRun)]);
   await new LolCreation(database,sources).tick(canRun);
   await reconcileTwitchMarkets(database.pool,database.namespace,provider.lifecycle);
   await reconcileTwitchMarkets(database.pool,database.namespace,provider.lifecycle);
   expect(sent.size).toBe(4);
   const markets=(await (await page.request.get(base+'/api/plot/v1/markets?plotBroadcaster=123')).json()).markets;
   expect(markets).toHaveLength(4);
   for(const market of markets)expect(market).toMatchObject({gameId:'21779',gameName:'League of Legends'});
   expect(markets.map((market:{title:string})=>market.title)).toEqual(expect.arrayContaining([
    'Will Streamer win their next LoL ranked game after close?',
    'Will Streamer record over 5.5 kills in their next ranked game after close?',
   ]));
   await page.reload();
   await page.getByLabel('Canal de Twitch').selectOption('streamer');
   await expect(page.getByText('Última ronda: 4 mercados.')).toBeVisible();
   for(const width of [360,320,1440]){
    await page.setViewportSize({width,height:720});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({path:test.info().outputPath(`operator-${width}.png`),fullPage:true});
   }
   await page.getByRole('button',{name:'Salir'}).click();
   await expect(page.getByLabel('Contraseña maestra')).toBeVisible();
   expect((await page.request.get(base+'/api/lol/channels')).status()).toBe(401);
   await page.getByLabel('Contraseña maestra').fill('fixture-master-password');
   await page.getByRole('button',{name:'Entrar'}).click();
   await page.getByLabel('Canal de Twitch').selectOption('other_streamer');
   await page.getByRole('button',{name:'Ingresar nombre a mano'}).click();
   expect(await database.query("SELECT 1 FROM plot_private.account_identities WHERE namespace=$1 AND provider='twitch' AND subject='456'",[database.namespace]).then(result=>result.rowCount)).toBe(0);
   await page.getByRole('checkbox',{name:'Crear mercados automáticamente'}).check();
   await page.getByRole('button',{name:'Guardar configuración'}).click();
   await expect(page.locator('main > [role=status]')).toHaveText('Configuración guardada.');
   await Promise.all([new LolCreation(database,sources,undefined,platformWallet).tick(canRun),new LolCreation(database,sources,undefined,platformWallet).tick(canRun)]);
   await reconcileTwitchMarkets(database.pool,database.namespace,provider.lifecycle);
   expect(publishedWallets).toEqual([...Array(4).fill('fixture-wallet'),...Array(4).fill(platformWallet)]);
   const historyURL=base+'/api/plot/v1/markets?plotBroadcaster=456';
   const publicHistory=(await (await page.request.get(historyURL)).json()).markets;
   expect(publicHistory).toHaveLength(4);
   for(const market of publicHistory)expect(market).toMatchObject({broadcasterId:'456',broadcasterLogin:'other_streamer',operatorManaged:true});

   const login=await accounts.loginWithTwitch({id:'456',login:'renamed_streamer',displayName:'Other',linkedAt:new Date().toISOString()});
   expect(login.created).toBe(true);
   expect(login.account).toMatchObject({wallet:null,isStreamer:false,hasChannelMarketHistory:true});
   const impostor=await accounts.loginWithTwitch({id:'457',login:'other_streamer',displayName:'Another channel',linkedAt:new Date().toISOString()});
   expect(impostor.account.hasChannelMarketHistory).toBeUndefined();
   await page.addInitScript(token=>localStorage.setItem('pointsToken',token),login.token);
   await page.goto(base+'/app#profile');
   const history=page.getByRole('region',{name:'Channel market history'});
   await expect(history.getByText('@renamed_streamer').first()).toBeVisible();
   await expect(history.getByRole('article')).toHaveCount(4);
   await expect(history.getByRole('button',{name:'Close bets'})).toHaveCount(0);
   await expect(history.getByRole('button',{name:'Create market'})).toHaveCount(0);
   for(const width of [360,320,1440]){
    await page.setViewportSize({width,height:720});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({path:test.info().outputPath(`channel-history-${width}.png`),fullPage:true});
   }
   expect(errors).toEqual([]);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
 });
});
