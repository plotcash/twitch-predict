import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { groupByGame, plotGameMatches, PlotHttpReadClient, parsePlotMarkets, plotChannelLabel, plotChannelMatches } from '../src/plot/plot-read-client.js';
const market = { id: 'm', broadcasterId: 'b', predictionId: 'p', marketIdentity: 'ab'.repeat(32), title: null, options: [{id:'yes',label:'Sí',optionIndex:null,stake:null},{id:'no',label:null,optionIndex:null,stake:null}], twitchStatus:'resolved', winnerId:'yes', chainStatus:null, streamerFee:null, treasuryFee:null, treasuryBps:null, streamerBps:null, closesAt:'2026-11-27T00:00:00Z', timeoutAt:'2026-11-28T00:00:00Z' };
test('read client requests public projection and preserves unconfirmed chain fields', async () => {
 let path = '', authorization: unknown;
 const client = new PlotHttpReadClient('https://example.test', async (url, init) => { path = url; authorization = (init.headers as Record<string,string>).authorization; return {ok:true, async json() { return { markets:[market] }; }}; });
 const rows = await client.markets();
 assert.equal(path, 'https://example.test/api/plot/v1/markets'); assert.equal(authorization, undefined);
 assert.equal(rows[0].chainStatus, null); assert.equal(rows[0].options[0].stake, null); assert.equal(rows[0].twitchStatus, 'resolved');
});
test('rejects incompatible or speculative chain data instead of treating it as confirmed', () => {
 assert.throws(() => parsePlotMarkets({ markets:[{...market, chainStatus:'resolved'}] }));
 assert.throws(() => parsePlotMarkets({ markets:[{...market, options:[{id:'yes',label:'Sí',stake:'600'}]}] }));
});

test('accepts verified indices and amounts without inferring fees', () => {
 const verified={...market,chainStatus:'open',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'600'},{id:'no',label:'No',optionIndex:1,stake:'400'}]};
 assert.equal(parsePlotMarkets({markets:[verified]})[0].options[0].stake,'600');
 assert.throws(()=>parsePlotMarkets({markets:[{...verified,options:[verified.options[0],{...verified.options[1],optionIndex:0}]}]}));
});
test('rejects unverified or excessive fee snapshots',()=>{
 assert.throws(()=>parsePlotMarkets({markets:[{...market,treasuryBps:200}]}));
 assert.throws(()=>parsePlotMarkets({markets:[{...market,chainStatus:'open',treasuryBps:7000,streamerBps:4000}]}));
});
test('labels markets by the streamer login and finds them by login or display name', () => {
 const [legacy] = parsePlotMarkets({ markets:[{...market, broadcasterId:'238990532'}] });
 assert.equal(legacy.broadcasterLogin, null); assert.equal(plotChannelLabel(legacy), '238990532');
 const [named] = parsePlotMarkets({ markets:[{...market, broadcasterId:'238990532', broadcasterLogin:'ram4dev', broadcasterName:'Ram4Dev'}] });
 assert.equal(plotChannelLabel(named), 'ram4dev');
 assert.ok(plotChannelMatches(named, '@RAM4')); assert.ok(plotChannelMatches(named, 'ram4dev')); assert.ok(plotChannelMatches(named, '2389'));
 assert.ok(!plotChannelMatches(named, 'otro'));
 assert.throws(() => parsePlotMarkets({ markets:[{...market, broadcasterLogin:'Not A Login'}] }));
});
test('keeps a match link only when it points to OP.GG, without hiding the market', () => {
 const match = {url:'https://op.gg/lol/summoners/euw/G2%20Jankos-unc2/matches/id%3D/1796402123000',champion:'Jayce',result:'WIN',kills:16,deaths:4,assists:9,startedAt:'2026-12-04T16:07:37.000Z'};
 assert.deepEqual(parsePlotMarkets({markets:[{...market,match}]})[0].match, match);
 for (const bad of [undefined, null, 'x', {...match,url:'javascript:alert(1)'}, {...match,url:'https://op.gg.evil.test/lol/'}, {...match,kills:'16'}]) assert.equal(parsePlotMarkets({markets:[{...market,match:bad}]})[0].match, null);
});

test('markets are found and grouped by game, and an incomplete game never hides a market', () => {
 const game = (gameId: unknown, gameName: unknown) => parsePlotMarkets({markets:[{...market,gameId,gameName}]})[0];
 const lol = game('21779','League of Legends'), valorant = game('516575','VALORANT'), unknown = game(undefined,undefined);
 for (const query of ['league','LoL',' legends ']) assert.ok(plotGameMatches(lol, query), query);
 for (const query of ['valorant','ll','']) assert.ok(!plotGameMatches(lol, query), query);
 assert.ok(!plotGameMatches(unknown, 'other'));
 for (const bad of [game('21779',null), game(null,'League of Legends'), game(21779,'League of Legends'), game('21779',' ')]) assert.deepEqual([bad.gameId,bad.gameName],[null,null]);
 assert.deepEqual(groupByGame([unknown,valorant,lol,valorant]).map(g => [g.id,g.name,g.markets.length]), [['21779','League of Legends',1],['516575','VALORANT',2],['other','Other',1]]);
});

test('unexpected incentives hide the bounty, not the market', () => {
 const incentives = {canAdd:true,backedOutcomeId:'yes',options:[{outcomeId:'yes',amount:'1500000',backers:2},{outcomeId:'no',amount:'0',backers:null}]};
 const read = (value: unknown) => parsePlotMarkets({markets:[{...market,incentives:value}]})[0];
 assert.deepEqual(read(incentives).incentives, incentives);
 assert.deepEqual(read({...incentives,canAdd:false,backedOutcomeId:null}).incentives, {...incentives,canAdd:false,backedOutcomeId:null});
 assert.equal(read(null).incentives, null);
 assert.equal('incentives' in read(undefined), false);
 const bad = [
  'x', [], {...incentives,canAdd:'yes'}, {...incentives,backedOutcomeId:'maybe'}, {...incentives,options:'x'},
  {...incentives,options:[{outcomeId:'other',amount:'1',backers:null}]},
  {...incentives,options:[{outcomeId:'yes',amount:'1',backers:null},{outcomeId:'yes',amount:'2',backers:null}]},
  {...incentives,options:[{outcomeId:'yes',amount:'1.5',backers:null}]},
  {...incentives,options:[{outcomeId:'yes',amount:'18446744073709551616',backers:null}]},
  {...incentives,options:[{outcomeId:'yes',amount:'1',backers:-1}]},
  {...incentives,options:[{outcomeId:'yes',amount:'1',backers:1.5}]},
  {...incentives,options:[{outcomeId:'yes',amount:'1'}]},
 ];
 for (const value of bad) { const parsed = read(value); assert.equal(parsed.incentives, null, JSON.stringify(value)); assert.equal(parsed.id, 'm'); }
});

test('markets(ids) asks for those ids, and no ids or an empty list asks for the feed', async () => {
 const paths: string[] = [];
 const client = new PlotHttpReadClient('https://example.test', async url => { paths.push(url); return {ok:true, async json() { return { markets:[market] }; }}; });
 assert.equal((await client.markets(['1:plot-a','2:p:b']))[0].id, 'm');
 await client.markets([]); await client.markets();
 assert.deepEqual(paths, ['https://example.test/api/plot/v1/markets?ids=1%3Aplot-a,2%3Ap%3Ab','https://example.test/api/plot/v1/markets','https://example.test/api/plot/v1/markets']);
 const failing = new PlotHttpReadClient('https://example.test', async () => ({ok:false, async json() { return {}; }}));
 await assert.rejects(failing.markets(['1:plot-a']));
});
