import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdirSync,writeFileSync} from 'node:fs';
import {CoinGeckoClient} from '../src/coingecko/client.js';
import {cloudApp} from '../src/cloud/app.js';
import {TradingChannels} from '../src/cloud/trading-channels.js';
import {TradingCreation} from '../src/cloud/trading-creation.js';
import {DATA_DELAY_MS,TradingResolution} from '../src/cloud/trading-resolution.js';
import {testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';
import {fixtureTradingSources} from './fixtures/trading.js';
import {FIVE,MINUTE,seriesFetch} from './fixtures/trading-series.js';

const KEY='CG-e2e-secret-key-0123456789abcdef0123456789';
const OUT='test-results/issue';

/**
 * #182 end to end over HTTP: the operator points a channel at SOL and turns automatic markets on through
 * the trading API, the creation worker opens a market, the resolution worker reads both prices from a
 * CoinGecko stub served over real HTTP (with the key only in its header) after the window ends, and the
 * public market API shows the question, the window and the evidence.
 */
test('an automatic SOL market opens, resolves from CoinGecko history and shows its evidence',async()=>{
 test.skip(!testDatabaseUrl,'needs PLOT_TEST_DATABASE_URL');
 mkdirSync(OUT,{recursive:true});
 await withDatabase(async database=>{
  let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
  const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
  const price=(at:number)=>at===windowStart?59.55:at===windowEnd?59.42:59.5+((at/FIVE)%3)/20;
  const {fetchImpl}=seriesFetch({clock:()=>clock,price});
  const seen:{path:string;key:string|undefined}[]=[];
  const stub=createServer(async(req,res)=>{
   const url=new URL(req.url!,'http://stub');
   seen.push({path:url.pathname+url.search,key:req.headers['x-cg-demo-api-key'] as string|undefined});
   if(req.headers['x-cg-demo-api-key']!==KEY){res.writeHead(401).end('{}');return;}
   const answer=await fetchImpl(`https://api.coingecko.com${url.pathname}${url.search}`);
   res.writeHead(answer.status,{'content-type':'application/json'}).end(await answer.text());
  });
  await new Promise<void>(resolve=>stub.listen(0,'127.0.0.1',resolve));
  const coingecko=new CoinGeckoClient({config:{apiKey:KEY,plan:'demo',baseUrl:`http://127.0.0.1:${(stub.address() as AddressInfo).port}/api/v3`,keyHeader:'x-cg-demo-api-key',rpm:30},ttlMs:0});

  const {sources}=fixtureTradingSources();
  const live={info:async(login:string)=>({login,id:'456',displayName:'Other',live:true})};
  const app=createServer(cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl!,PLOT_TRADING_ENABLED:'true',PLOT_LOL_OPERATOR_PASSWORD:'fixture-master-password'},
   fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'}}),{tradingSources:sources}));
  await new Promise<void>(resolve=>app.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  try{
   const login=await fetch(base+'/api/trading/operator/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'fixture-master-password'})});
   expect(login.status).toBe(204);
   const cookie=login.headers.get('set-cookie')!.split(';')[0];
   const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)});
   expect((await post('/api/trading/operator/channels/other_streamer/asset',{ref:{kind:'coin',coingeckoId:'solana'}})).status).toBe(200);
   const settings=await post('/api/trading/operator/channels/other_streamer/settings',{settings:{autoOpen:true,templates:['direction'],windowMinutes:15,cadenceMinutes:20,betSeconds:180},revision:1});
   expect(settings.status).toBe(200);

   const creation=new TradingCreation(database,{channels:new TradingChannels(database,sources),sources:{coingecko,stream:live},operatorWallet:'11111111111111111111111111111112',providerId:'solana-devnet',now:()=>clock});
   await creation.tick(async()=>true);
   const marketsOf=async()=>(await (await fetch(base+'/api/plot/v1/markets?plotBroadcaster=456')).json()).markets;
   const [opened]=await marketsOf();
   expect(opened.title).toBe(`¿SOL termina arriba de su precio de las ${new Date(windowStart).toISOString().slice(11,16)} UTC a las ${new Date(windowEnd).toISOString().slice(11,16)} UTC?`);
   expect(opened.options.map((option:{label:string})=>option.label)).toEqual(['Sí, termina arriba','No, igual o abajo']);
   expect(opened.trading).toMatchObject({asset:{kind:'coin',coingeckoId:'solana'},template:'direction',rule:'close_above_open',windowStart:new Date(windowStart).toISOString(),windowEnd:new Date(windowEnd).toISOString(),source:'coingecko_market_chart',evidence:null});
   expect(Date.parse(opened.closesAt)).toBeLessThan(windowStart);

   const resolution=new TradingResolution(database,{coingecko},{now:()=>clock});
   clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart-1;
   expect(await resolution.resolvePending()).toEqual([]);
   clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
   expect((await resolution.resolvePending()).length).toBe(1);
   await new Promise(resolve=>setTimeout(resolve,1100));
   const [resolved]=await marketsOf();
   expect([resolved.twitchStatus,resolved.winnerId]).toEqual(['resolved','1']);
   const evidence=resolved.trading.evidence;
   expect(evidence.points.map((point:{at:number;price:number})=>[new Date(point.at).toISOString(),point.price])).toEqual([[new Date(windowStart).toISOString(),59.55],[new Date(windowEnd).toISOString(),59.42]]);
   expect([evidence.side,evidence.changePct,evidence.request.endpoint]).toEqual(['no',-0.218304,'/coins/solana/market_chart/range']);
   expect(JSON.stringify(resolved)).not.toContain(KEY);
   expect(seen.every(call=>call.key===KEY&&!call.path.includes(KEY))).toBe(true);
   writeFileSync(`${OUT}/trading-market-e2e.json`,JSON.stringify({opened:{title:opened.title,options:opened.options,closesAt:opened.closesAt,trading:opened.trading},resolved:{twitchStatus:resolved.twitchStatus,winnerId:resolved.winnerId,trading:resolved.trading}},null,1));
  }finally{
   await new Promise<void>(resolve=>app.close(()=>resolve()));
   await new Promise<void>(resolve=>stub.close(()=>resolve()));
  }
 });
});
