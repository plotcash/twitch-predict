import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {createHmac} from 'node:crypto';
import type {Accounts} from '../src/cloud/accounts.js';
import type {Database} from '../src/cloud/database.js';
import {TradingChannels,DEFAULT_TRADING_SETTINGS,type TradingCandidate} from '../src/cloud/trading-channels.js';
import {CHAT_MESSAGE_MAX,TradingChat,assetSourceName,canChangeCoin,creditedQuote,fitTitle,parseCoinCommand,pickCoin,quoteText,resultText} from '../src/cloud/trading-chat.js';
import {TradingContextService} from '../src/cloud/trading-context.js';
import {TradingCreation} from '../src/cloud/trading-creation.js';
import {DATA_DELAY_MS,TradingResolution} from '../src/cloud/trading-resolution.js';
import {CloudTwitchBot} from '../src/cloud/twitch-bot.js';
import {chatMarkets} from '../src/markets/read.js';
import type {MarketProviders} from '../src/markets/registry.js';
import type {TradingAsset} from '../src/trading/types.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';
import {grantStreamer} from './fixtures/streamer-role.js';
import {FIVE,MINUTE,seriesCoinGecko} from './fixtures/trading-series.js';
import {fixtureTradingSources} from './fixtures/trading.js';

const SOL:TradingAsset={kind:'coin',coingeckoId:'solana',symbol:'SOL',name:'Solana'};
const candidate=(id:string,symbol:string,name:string,rank:number|null,priced=true):TradingCandidate=>({ref:{kind:'coin',coingeckoId:id},symbol,name,source:'coingecko',priceUsd:priced?1:null,change24hPct:null,marketCapRank:rank,liquidity:null,
 asset:priced?{kind:'coin',coingeckoId:id,symbol,name}:null,unavailable:priced?null:{reason:'no_price'}});

test('!coin parser: the command alone, with a symbol, name or mint, and nothing else',()=>{
 assert.deepEqual(parseCoinCommand('!coin'),{query:null});
 assert.deepEqual(parseCoinCommand('  !COIN   '),{query:null});
 assert.deepEqual(parseCoinCommand('!coin SOL'),{query:'SOL'});
 assert.deepEqual(parseCoinCommand('!coin $sol'),{query:'sol'});
 assert.deepEqual(parseCoinCommand('!coin wrapped solana '),{query:'wrapped solana'});
 assert.deepEqual(parseCoinCommand('!coin So11111111111111111111111111111111111111112'),{query:'So11111111111111111111111111111111111111112'});
 assert.deepEqual(parseCoinCommand('!coin sol \u{E0000}'),{query:'sol'},'the tag character chat clients append is ignored');
 for(const text of ['!coins','!coinsol','coin sol','hi !coin sol','!plot',''])assert.equal(parseCoinCommand(text),null,text);
});

test('!coin permissions: only the broadcaster or a moderator, as the EventSub badges say',()=>{
 const base={chatterId:'99',broadcasterId:'123'};
 assert.equal(canChangeCoin({...base,chatterId:'123',badges:[]}),true,'the broadcaster, even without a badge');
 assert.equal(canChangeCoin({...base,badges:[{set_id:'broadcaster',id:'1'}]}),true);
 assert.equal(canChangeCoin({...base,badges:[{set_id:'moderator',id:'1'}]}),true);
 assert.equal(canChangeCoin({...base,badges:[{set_id:'lead_moderator',id:'1'}]}),true);
 for(const set_id of ['vip','subscriber','founder','partner','staff'])assert.equal(canChangeCoin({...base,badges:[{set_id,id:'1'}]}),false,set_id);
 assert.equal(canChangeCoin({...base,badges:[]}),false);
});

test('!coin picks one candidate or says why, and never guesses between close matches',()=>{
 const solana=candidate('solana','SOL','Solana',7),wrapped=candidate('wrapped-solana','SOL','Wrapped SOL',null),sns=candidate('solana-name-service','SNS','Solana Name Service',2737,false);
 assert.deepEqual(pickCoin('sol',[solana,sns]),{kind:'pick',candidate:solana},'the only priced candidate');
 assert.deepEqual(pickCoin('sol',[solana,wrapped,candidate('solanium','SLIM','Solanium',900)]),{kind:'pick',candidate:solana},'the ranked leader among exact matches');
 assert.deepEqual(pickCoin('wrapped-solana',[solana,wrapped]),{kind:'pick',candidate:wrapped},'an exact CoinGecko id');
 const twins=[candidate('a','PEPE','Pepe',40),candidate('b','PEPE','Pepe on Solana',90)];
 assert.deepEqual(pickCoin('pepe',twins),{kind:'choose',options:twins},'two ranked matches close together');
 assert.equal(pickCoin('foo',[candidate('x','X','X',1),candidate('y','Y','Y',2)]).kind,'choose');
 assert.deepEqual(pickCoin('sns',[sns]),{kind:'none',reason:'SNS has no CoinGecko price right now.'});
 assert.deepEqual(pickCoin('zzz',[]),{kind:'none',reason:'No coin or Solana token matches “zzz”.'});
 assert.deepEqual(pickCoin('zzz',[],true),{kind:'none',reason:'CoinGecko did not answer. Try again in a minute.'});
});

test('chat texts carry units and signs: price in USD, change with + or −, both prices of a result',()=>{
 assert.equal(quoteText('SOL',59.55,-0.5044),'SOL $59.55 (−0.50% 24h)');
 assert.equal(quoteText('SOL',59.55,1.2),'SOL $59.55 (+1.20% 24h)');
 assert.equal(quoteText('BONK',0.00001234,null),'BONK $0.00001234');
 assert.equal(creditedQuote('SOL',59.55,-0.5044,'CoinGecko'),'SOL $59.55 (−0.50% 24h) via CoinGecko');
 assert.equal(creditedQuote('BONK',0.00001234,null,'GeckoTerminal'),'BONK $0.00001234 via GeckoTerminal');
 assert.equal(creditedQuote('SOL',null,null,'CoinGecko'),'SOL','no price, nothing to credit');
 assert.equal(assetSourceName(SOL),'CoinGecko');
 assert.equal(assetSourceName({kind:'solana_token'}),'GeckoTerminal');
 assert.equal(fitTitle('Short title',100),'Short title');
 const long=fitTitle('x'.repeat(600),100);
 assert.equal([...long].length,CHAT_MESSAGE_MAX-100);assert.ok(long.endsWith('…'));
 const at=Date.parse('2026-12-09T15:20:00Z');
 const market={title:'Will SOL close above its 15:20 UTC price at 15:35 UTC?',options:[{id:'0',label:'Yes, higher'},{id:'1',label:'No, same or lower'}],winnerId:'0'};
 const evidence={template:'direction' as const,rule:'close_above_open' as const,window:{start:at,end:at+15*MINUTE},source:'coingecko_market_chart' as const,asset:SOL,request:{endpoint:'/x',params:{}},
  points:[{at:at+15*MINUTE,price:59.61,source:'coingecko_market_chart' as const},{at,price:59.52,source:'coingecko_market_chart' as const}],decidedAt:new Date(at+21*MINUTE).toISOString(),changePct:0.151209,side:'yes' as const};
 assert.equal(resultText(market,{asset:SOL,source:'coingecko_market_chart',evidence}),
  'Result: Will SOL close above its 15:20 UTC price at 15:35 UTC? Winner: Yes, higher. SOL $59.52 at 15:20 UTC → $59.61 at 15:35 UTC (+0.15%). Data: CoinGecko.');
 assert.match(resultText({...market,winnerId:null},{asset:SOL,source:'coingecko_market_chart',evidence:{...evidence,side:undefined,changePct:undefined,cancelReason:'missing_point',points:[evidence.points[1]]}}),/^Canceled: .* every bet is refunded\.$/);
});

const config={clientId:'fixture',clientSecret:'fixture-secret',origin:'https://plot.example'};
const secret=createHmac('sha256',config.clientSecret).update('plot-eventsub-webhook-v1').digest('hex');
const twitch:typeof fetch=async input=>{
 const url=String(input);
 if(url.endsWith('/token'))return Response.json({access_token:'fixture-token',expires_in:3600});
 if(url.includes('/users?login='))return Response.json({data:[{id:'42',login:'plotfun'}]});
 if(url.includes('/authorization/users?'))return Response.json({data:[{user_id:'42',has_authorized:true,scopes:['user:bot','user:read:chat','user:write:chat']}]});
 if(url.includes('/eventsub/subscriptions'))return Response.json({data:[{id:'sub',status:'enabled',type:'channel.chat.message',condition:{broadcaster_user_id:'123',user_id:'42'},transport:{method:'webhook',callback:config.origin+'/api/twitch/bot/webhook'}}]});
 if(url.endsWith('/chat/messages'))return Response.json({data:[{is_sent:true}]});
 throw new Error('Unexpected Twitch URL');
};
async function connectStreamer(accounts:Accounts){
 const login=await accounts.walletLogin('wallet-a');
 await accounts.linkTwitch(login.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
 await grantStreamer(accounts,login.token);await accounts.setBotEnabled(login.token,true);
}
let sequence=0;
function chat(bot:CloudTwitchBot,chatter:string,text:string,badges:{set_id:string;id:string}[]=[]){
 const id=`event-${++sequence}`,stamp=new Date().toISOString();
 const body=Buffer.from(JSON.stringify({subscription:{type:'channel.chat.message',condition:{broadcaster_user_id:'123',user_id:'42'}},event:{broadcaster_user_id:'123',broadcaster_user_name:'Streamer',chatter_user_id:chatter,badges,message:{text}}}));
 const headers={'twitch-eventsub-message-id':id,'twitch-eventsub-message-timestamp':stamp,'twitch-eventsub-message-type':'notification','twitch-eventsub-message-signature':'sha256='+createHmac('sha256',secret).update(id+stamp).update(body).digest('hex')};
 return bot.webhook(headers,body).then(result=>({id,result}));
}
const delivery=async(database:Database,id:string)=>(await database.query<{message:string}>('SELECT message FROM plot_private.bot_deliveries WHERE namespace=$1 AND id=$2',[database.namespace,id])).rows[0]?.message;

test('!coin from a mod sets the asset through setTradingAsset, viewers only read it, and with trading off the bot stays quiet',sqlOptions,()=>withDatabase(async(database,accounts)=>{
 await connectStreamer(accounts);
 const {sources}=fixtureTradingSources();
 const channels=new TradingChannels(database,sources);
 const trading=new TradingChat(database,{channels,context:new TradingContextService(sources.coingecko)});
 const bot=new CloudTwitchBot(database,{...config,trading},twitch);
 await bot.sync(async()=>[]);

 const before=await chat(bot,'99','!coin');
 assert.equal(before.result.status,204);await bot.idle();
 assert.equal(await delivery(database,`chat:${before.id}`),'No coin set yet. The streamer or a mod can set one with !coin <symbol>.');

 const viewer=await chat(bot,'99','!coin sol',[{set_id:'subscriber',id:'12'}]);await bot.idle();
 assert.equal(await delivery(database,`chat:${viewer.id}`),undefined,'a viewer gets no reply');
 assert.equal(await channels.getTradingChannel('streamer'),null,'and changes nothing');

 const mod=await chat(bot,'77','!coin sol',[{set_id:'moderator',id:'1'}]);
 assert.equal(mod.result.status,204,'the webhook answers before the search');await bot.idle();
 assert.equal(await delivery(database,`chat:${mod.id}`),'Now: SOL $59.55 (−0.50% 24h) via CoinGecko');
 const saved=await channels.getTradingChannel('streamer');
 assert.deepEqual([saved?.asset,saved?.assetSource,saved?.twitchId],[SOL,'chat','123']);

 const show=await chat(bot,'99','!coin');await bot.idle();
 assert.equal(await delivery(database,`chat:${show.id}`),'Watching: SOL $59.55 (−0.50% 24h) via CoinGecko');

 const none=await chat(bot,'123','!coin DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');await bot.idle();
 assert.equal(await delivery(database,`chat:${none.id}`),'No coin or Solana token matches “DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263”. Nothing changed.');
 assert.deepEqual((await channels.getTradingChannel('streamer'))?.asset,SOL);

 const off=new CloudTwitchBot(database,config,twitch);
 const quiet=await chat(off,'77','!coin sol',[{set_id:'moderator',id:'1'}]);await off.idle();
 assert.equal(await delivery(database,`chat:${quiet.id}`),undefined,'without PLOT_TRADING_ENABLED there is no !coin');
}));

test('the bot announces a trading market once when it opens and once with both prices when it resolves',sqlOptions,()=>withDatabase(async(database,accounts)=>{
 await connectStreamer(accounts);
 let clock=Math.floor(Date.now()/FIVE)*FIVE+30_000;
 const windowStart=Math.ceil((clock+180_000+MINUTE)/FIVE)*FIVE,windowEnd=windowStart+15*MINUTE;
 const {client}=seriesCoinGecko({clock:()=>clock,price:at=>(at===windowStart?59.52:at===windowEnd?59.61:59.5)});
 const live={info:async(login:string)=>({login,id:'123',displayName:'Streamer',live:true})};
 const channels=new TradingChannels(database,{coingecko:{} as never,stream:live});
 const identity={login:'streamer',twitchId:'123',displayName:'Streamer'};
 await channels.setTradingAsset(identity,{...candidate('solana','SOL','Solana',7),asset:SOL},'operator');
 const channel=await channels.configure(identity,{settings:{...DEFAULT_TRADING_SETTINGS,autoOpen:true,templates:['direction']},revision:1});
 const {prediction}=await new TradingCreation(database,{channels,sources:{coingecko:client,stream:live},operatorWallet:'11111111111111111111111111111112',providerId:'solana-devnet',now:()=>clock}).create(channel);
 assert.ok(prediction);
 await database.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view) VALUES($1,'123',$2,$3::jsonb)`,
  [database.namespace,prediction,JSON.stringify({chainStatus:'open',options:[{id:'0',optionIndex:0,stake:'0'},{id:'1',optionIndex:1,stake:'0'}],streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null})]);
 const providers={get:()=>({config:{asset:{}},marketIdentity:()=>''})} as unknown as MarketProviders;
 let quotes=0;
 const context={get:async()=>{quotes++;return {priceUsd:59.55,change24hPct:-0.6} as Awaited<ReturnType<TradingContextService['get']>>;}};
 const trading=new TradingChat(database,{channels,context,providers,now:()=>clock});
 const bot=new CloudTwitchBot(database,{...config,trading},twitch,()=>clock);
 const snapshot=(id:string)=>chatMarkets(database,providers,id,clock);
 const marketId=`123:${prediction}`,url='https://plot.example/app?channel=streamer#markets';
 const hhmm=(ms:number)=>new Date(ms).toISOString().slice(11,16);

 await bot.sync(snapshot);await bot.sync(snapshot);
 assert.equal(await delivery(database,`prediction:123:${marketId}`),
  `New market: Will SOL close above its ${hhmm(windowStart)} UTC price at ${hhmm(windowEnd)} UTC? SOL $59.55, −0.60% 24h via CoinGecko. Predict: ${url}`);
 assert.equal(quotes,1,'an announced market asks CoinGecko nothing more');
 assert.equal((await database.query("SELECT 1 FROM plot_private.bot_deliveries WHERE namespace=$1 AND id LIKE 'prediction:%'",[database.namespace])).rowCount,1,'the generic announcement does not repeat it');

 clock=windowEnd+DATA_DELAY_MS.coingecko_market_chart;
 assert.equal((await new TradingResolution(database,{coingecko:client},{now:()=>clock}).resolvePending(async()=>true)).length,1);
 await bot.sync(snapshot);await bot.sync(snapshot);
 assert.equal(await delivery(database,`trading-result:123:${marketId}`),
  `Result: Will SOL close above its ${hhmm(windowStart)} UTC price at ${hhmm(windowEnd)} UTC? Winner: Yes, higher. SOL $59.52 at ${hhmm(windowStart)} UTC → $59.61 at ${hhmm(windowEnd)} UTC (+0.15%). Data: CoinGecko.`);
 assert.equal((await database.query("SELECT 1 FROM plot_private.bot_deliveries WHERE namespace=$1 AND id LIKE 'trading-result:%'",[database.namespace])).rowCount,1);

 clock+=31*MINUTE;
 assert.deepEqual(await trading.announcements('123',url),[],'old results are not announced when the bot reconnects');
}));
