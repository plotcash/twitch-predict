import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import type {AccountProfile} from '../src/identity.js';
import type {Database} from '../src/cloud/database.js';
import {createMarketInput,registerMarket} from '../src/cloud/create-market.js';
import {rankedTemplates} from '../src/cloud/lol-creation.js';
import type {LolMatch} from '../src/lol/opgg-mcp.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const streamer:AccountProfile={id:'acct-1',name:'Jankos',wallet:'Wallet1111111111111111111111111111111111111',twitch:{id:'42',login:'jankos',displayName:'Jankos',linkedAt:'2026-12-01T00:00:00.000Z'},google:null,isStreamer:true,streamerChannels:['jankos']};
const market=(extra:object={})=>({title:'Will I win?',options:['Yes','No'],durationSeconds:60,intentId:'intent-0001',...extra});
const backed=async(database:Database,prediction:string)=>(await database.query<{backed_outcome:string|null}>('SELECT backed_outcome FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,prediction])).rows[0]?.backed_outcome;

test('streamer market stores the chosen backed outcome',sqlOptions,()=>withDatabase(async database=>{
 const chosen=await registerMarket(database,streamer,createMarketInput.parse(market({backedOption:1})));
 assert.equal(await backed(database,chosen),'1');
 // A direct API call without the field leaves no backable option.
 const none=await registerMarket(database,streamer,createMarketInput.parse(market({intentId:'intent-0002'})));
 assert.equal(await backed(database,none),null);
 // Retrying the same intent with another option is a different market, not a silent change.
 await assert.rejects(registerMarket(database,streamer,createMarketInput.parse(market({backedOption:0}))),/Market conflict/);
 assert.equal(await backed(database,chosen),'1');
 // The same retry keeps working.
 assert.equal(await registerMarket(database,streamer,createMarketInput.parse(market({backedOption:1}))),chosen);
}));

test('createMarketInput rejects backedOption 2',()=>{
 assert.equal(createMarketInput.safeParse(market({backedOption:2})).success,false);
 assert.equal(createMarketInput.safeParse(market({backedOption:'1'})).success,false);
 assert.equal(createMarketInput.parse(market({backedOption:0})).backedOption,0);
});

const game=(id:string,stats:Partial<LolMatch>={}):LolMatch=>({id,startedAt:new Date(Date.parse('2026-12-01T10:00:00Z')+Number(id)*3600_000),endedAt:new Date(Date.parse('2026-12-01T10:30:00Z')+Number(id)*3600_000),lengthSeconds:1800,gameType:'SOLORANKED',result:'WIN',champion:'Viego',kills:6,deaths:3,assists:8,...stats});

test('LoL templates back Win, Over kills, Over assists and Under deaths',()=>{
 const templates=rankedTemplates('Jankos',[game('1'),game('2'),game('3')]);
 assert.deepEqual(templates.map(template=>template.options[template.backedOption]),['Win','Over 6.5','Under 3.5','Over 8.5']);
 // With fewer than three games only the win market exists, and it still backs Win.
 assert.deepEqual(rankedTemplates('Jankos',[game('1')]).map(template=>template.options[template.backedOption]),['Win']);
});

test('migration 021 keeps the previous INSERT working and backfills open LoL markets',sqlOptions,()=>withDatabase(async database=>{
 // The column list the code before #111 wrote.
 const insert=(prediction:string,title:string,labels:object)=>database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,broadcaster_login,broadcaster_name,operator_managed,provider_id,game_id)
  VALUES($1,'42',$2,'w','["0","1"]'::jsonb,now()+interval '1 minute',now()+interval '1 day',$3,$4::jsonb,'jankos','Jankos',false,'solana-devnet',NULL)`,[database.namespace,prediction,title,JSON.stringify(labels)]);
 const lol=(prediction:string,metric:string,threshold:number|null)=>database.query(`INSERT INTO plot_private.lol_market_resolution(namespace,broadcaster,prediction,accounts,opened_at,metric,threshold) VALUES($1,'42',$2,'[]'::jsonb,now(),$3,$4)`,[database.namespace,prediction,metric,threshold]);
 await insert('manual','Will I win?',{0:'Yes',1:'No'});
 await insert('win','Will Jankos win their next LoL ranked game after close?',{0:'Win',1:'Lose'});await lol('win','win',null);
 await insert('deaths','Will Jankos record over 3.5 deaths in their next ranked game after close?',{0:'Over 3.5',1:'Under 3.5'});await lol('deaths','deaths',3.5);
 await insert('kills-settled','Will Jankos record over 6.5 kills in their next ranked game after close?',{0:'Over 6.5',1:'Under 6.5'});await lol('kills-settled','kills',6.5);
 await database.query("UPDATE plot_private.plot_twitch_markets SET chain_settled_at=now() WHERE namespace=$1 AND prediction='kills-settled'",[database.namespace]);
 for(const prediction of ['manual','win','deaths','kills-settled'])assert.equal(await backed(database,prediction),null);
 // migrate() already ran 021 for this database; running it again is what it does to rows written by the previous code.
 await database.query(readFileSync('migrations/021-market-backed-outcome.sql','utf8'));
 assert.deepEqual(Object.fromEntries(await Promise.all(['manual','win','deaths','kills-settled'].map(async prediction=>[prediction,await backed(database,prediction)]))),
  {manual:null,win:'0',deaths:'1','kills-settled':null});
 // The column only takes one of the market's own outcomes.
 await assert.rejects(database.query("UPDATE plot_private.plot_twitch_markets SET backed_outcome='2' WHERE namespace=$1 AND prediction='manual'",[database.namespace]),/plot_twitch_markets_backed_outcome/);
}));
