import {test} from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair} from '@solana/web3.js';
import {PlotSession} from '../src/house-bots/client.js';
import {Reporter,runHouseBots,tick,type HouseBotsDeps,type LogLine} from '../src/house-bots/run.js';
import {fakeBotRpc,fakePlotApi,feedMarket} from './fixtures/house-bots.js';

const API='http://127.0.0.1:4010';
// Every line and every secret of every scenario, for the last test.
const everyLine:LogLine[]=[],secrets:string[]=[];
const setup=(options:Parameters<typeof fakePlotApi>[0]={})=>{
  const api=fakePlotApi(options),bot=fakeBotRpc(),keypairs={a:Keypair.generate(),b:Keypair.generate()};
  const sessions={a:new PlotSession({api:API,keypair:keypairs.a,fetch:api.fetch}),b:new PlotSession({api:API,keypair:keypairs.b,fetch:api.fetch})};
  const lines:LogLine[]=[],sleeps:number[]=[];
  const deps:HouseBotsDeps={sessions,rpc:bot.rpc,settings:{amount:null,pollMs:15_000,closeMarginMs:20_000,minSolLamports:10_000_000},now:Date.now,
    log:line=>{lines.push(line);everyLine.push(line);},sleep:async ms=>{sleeps.push(ms);}};
  for(const keypair of Object.values(keypairs))for(const key of [keypair.secretKey,keypair.secretKey.subarray(0,32)])
    secrets.push(JSON.stringify(Array.from(key)),Array.from(key).join(','),bs58.encode(key),Buffer.from(key).toString('base64'));
  // Read at the end: the API fills these arrays as the scenario runs.
  const state=api.state;
  secretSources.push(()=>[...state.tokens,...state.messages,...state.challengeIds,...state.loginSignatures,...state.transactions]);
  return {api,bot,keypairs,sessions,lines,sleeps,deps,reporter:new Reporter(deps.log)};
};
const secretSources:(()=>string[])[]=[];
const events=(lines:LogLine[],event:string)=>lines.filter(line=>line.event===event);
const bets=(lines:LogLine[])=>events(lines,'house_bot_bet');

test('refuses to run outside devnet, before signing in',async()=>{
  const mainnet=setup({network:'mainnet-beta',markets:[feedMarket()]});
  assert.equal(await tick(mainnet.deps,mainnet.reporter),'refuse');
  assert.deepEqual(mainnet.lines,[{event:'house_bots_refused',reason:'network',network:'mainnet-beta'}]);
  assert.equal(await runHouseBots(mainnet.deps,new AbortController().signal),78);
  assert.deepEqual(mainnet.sleeps,[]);

  const genesis=setup({markets:[feedMarket()]});
  genesis.bot.state.genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
  assert.equal(await runHouseBots(genesis.deps,new AbortController().signal),78);
  assert.deepEqual(genesis.lines,[{event:'house_bots_refused',reason:'genesis'}]);
  for(const h of [mainnet,genesis]){
    assert.ok(h.api.calls.every(call=>!call.path.startsWith('/api/auth/')&&call.route!=='markets'&&call.route!=='prepare'));
    assert.equal(h.bot.count('getBalance'),0);
  }
});

test('logs each cause once per bot and market and forgets markets that leave the feed',async()=>{
  const market=feedMarket();
  const h=setup({markets:[market]});
  h.bot.state.usdc.set(h.sessions.a.wallet,0n);
  for(let i=0;i<3;i++)assert.equal(await tick(h.deps,h.reporter),'ok');
  const causes=()=>bets(h.lines).map(line=>`${line.bot}:${line.kind==='failed'?line.reason:line.kind}`).sort();
  assert.deepEqual(causes(),['a:insufficient_usdc','b:placed']);
  const poor=bets(h.lines).find(line=>line.bot==='a')!,placed=bets(h.lines).find(line=>line.bot==='b')!;
  assert.deepEqual({...poor,detail:undefined},{event:'house_bot_bet',bot:'a',wallet:h.sessions.a.wallet,marketId:market.id,title:market.title,option:poor.option,amount:'100000',kind:'failed',reason:'insufficient_usdc',detail:undefined});
  assert.notEqual(poor.option,placed.option);
  assert.equal(placed.status,'submitted');
  assert.equal(typeof placed.signature,'string');

  h.api.state.markets=[];
  await tick(h.deps,h.reporter);
  h.api.state.markets=[market];
  await tick(h.deps,h.reporter);
  assert.deepEqual(causes(),['a:insufficient_usdc','a:insufficient_usdc','b:already_placed','b:placed']);
  // Plan skips are logged once too.
  const full=setup({markets:[feedMarket({venue:{by:'Byte',account:'x',minBet:'100000',maxBet:'50000000',maxPool:'50000'}})]});
  for(let i=0;i<3;i++)await tick(full.deps,full.reporter);
  assert.equal(events(full.lines,'house_bot_skip').length,1);
  assert.equal(events(full.lines,'house_bot_skip')[0].reason,'limit');
  assert.equal(full.api.count('prepare'),0);
});

test('does not retry terminal failures while the market stays in the feed',async()=>{
  const h=setup({markets:[feedMarket()]});
  const closed={status:409,body:{error:'Market closed',code:'market_closed'}};
  h.api.state.reply('prepare',closed,closed);
  for(let i=0;i<3;i++)await tick(h.deps,h.reporter);
  assert.equal(h.api.count('prepare'),2,'one prepare per bot in 3 ticks');
  assert.deepEqual(bets(h.lines).map(line=>line.reason),['market_closed','market_closed']);

  // A transient failure (5xx or the API rate limit) is retried on the next tick, not within it, and logged once.
  for(const down of [{status:503,body:{error:'Byte unavailable'}},{status:429,body:{error:'Too many requests'}}]){
    const t=setup({markets:[feedMarket()]});
    t.api.state.reply('prepare',down,down,down,down);
    await tick(t.deps,t.reporter);
    assert.equal(t.api.count('prepare'),2,String(down.status));
    await tick(t.deps,t.reporter);
    await tick(t.deps,t.reporter);
    assert.equal(t.api.count('prepare'),6,String(down.status));
    assert.deepEqual(bets(t.lines).map(line=>line.kind==='failed'?line.reason:line.kind).sort(),['api_unavailable','api_unavailable','placed','placed'],String(down.status));
  }
});

test('keeps betting with the funded bot while the other one has no funds',async()=>{
  const h=setup({markets:[feedMarket(),feedMarket()]});
  h.bot.state.sol.set(h.sessions.a.wallet,0);
  assert.equal(await tick(h.deps,h.reporter),'ok');
  assert.deepEqual(bets(h.lines).map(line=>`${line.bot}:${line.kind==='failed'?line.reason:line.kind}`).sort(),['a:insufficient_sol','a:insufficient_sol','b:placed','b:placed']);
  assert.equal(events(h.lines,'house_bot_bet').find(line=>line.bot==='a')!.detail,'have=0 need=10000000');
  // Funded: it bets on the next tick.
  h.bot.state.sol.delete(h.sessions.a.wallet);
  await tick(h.deps,h.reporter);
  assert.equal(bets(h.lines).filter(line=>line.bot==='a'&&line.kind==='placed').length,2);
  assert.equal(h.api.state.intents.length,4);
});

test('a bot still bets when the pool only has room for its own bet',async()=>{
  const market=feedMarket({venue:{by:'Byte',account:Keypair.generate().publicKey.toBase58(),minBet:'100000',maxBet:'50000000',maxPool:'200000'}});
  const h=setup({markets:[market]});
  h.bot.state.usdc.set(h.sessions.a.wallet,0n);
  await tick(h.deps,h.reporter);
  const placed=bets(h.lines).find(line=>line.bot==='b'&&line.kind==='placed')!;
  // The feed now shows bot b's stake: room for one more bet.
  h.api.state.markets=[{...market,options:(market.options as {optionIndex:number}[]).map(option=>option.optionIndex===placed.option?{...option,stake:'100000'}:option)}];
  h.bot.state.usdc.delete(h.sessions.a.wallet);
  await tick(h.deps,h.reporter);
  assert.deepEqual(events(h.lines,'house_bot_skip'),[]);
  assert.deepEqual(bets(h.lines).map(line=>`${line.bot}:${line.kind==='failed'?line.reason:line.kind}`).sort(),['a:insufficient_usdc','a:placed','b:placed']);
  // Both done: later ticks neither bet nor skip, even with the pool full.
  h.api.state.markets=[{...market,options:(market.options as {optionIndex:number}[]).map(option=>({...option,stake:'100000'}))}];
  const prepares=h.api.count('prepare');
  await tick(h.deps,h.reporter);
  assert.equal(h.api.count('prepare'),prepares);
  assert.deepEqual(events(h.lines,'house_bot_skip'),[]);
});

test('skips the tick when the API or the RPC is down and keeps running',async()=>{
  const h=setup({markets:[feedMarket()]});
  h.api.state.down=true;
  for(let i=0;i<3;i++)assert.equal(await tick(h.deps,h.reporter),'ok');
  h.api.state.down=false;
  h.api.state.reply('markets',{status:503,body:{error:'Markets unavailable'}});
  await tick(h.deps,h.reporter);
  assert.deepEqual(events(h.lines,'house_bots_unavailable'),[{event:'house_bots_unavailable',reason:'api_unavailable',step:'config'}]);
  assert.equal(h.api.count('prepare'),0);
  // Recovered: it bets, and a new outage is logged again.
  await tick(h.deps,h.reporter);
  assert.equal(bets(h.lines).filter(line=>line.kind==='placed').length,2);
  h.api.state.reply('markets',{status:503,body:{error:'Markets unavailable'}});
  await tick(h.deps,h.reporter);
  h.bot.state.failing.add('getGenesisHash');
  await tick(h.deps,h.reporter);
  await tick(h.deps,h.reporter);
  assert.deepEqual(events(h.lines,'house_bots_unavailable').map(line=>[line.reason,line.step]),[['api_unavailable','config'],['api_unavailable','markets'],['rpc_unavailable','genesis']]);

  // The loop survives an outage and stops on the signal.
  const loop=setup({markets:[feedMarket()]});
  loop.api.state.down=true;
  const controller=new AbortController();
  loop.deps.sleep=async()=>{loop.sleeps.push(0);if(loop.sleeps.length===3)controller.abort();};
  assert.equal(await runHouseBots(loop.deps,controller.signal),0);
  assert.equal(loop.api.count('config'),3);
  assert.equal(events(loop.lines,'house_bots_unavailable').length,1);
});

test('waits the poll interval between ticks, never less than 15 s, and never overlaps',async()=>{
  for(const [pollMs,expected] of [[5_000,15_000],[15_000,15_000],[45_000,45_000]] as const){
    const h=setup({markets:[feedMarket()]});
    h.deps.settings={...h.deps.settings,pollMs};
    let active=0,most=0;
    const genesis=h.bot.rpc.getGenesisHash.bind(h.bot.rpc);
    // A slow tick: the RPC takes 20 ms.
    h.bot.rpc.getGenesisHash=async()=>{active++;most=Math.max(most,active);await new Promise(resolve=>setTimeout(resolve,20));active--;return genesis();};
    const controller=new AbortController();
    h.deps.sleep=async ms=>{assert.equal(active,0,'the previous tick ended before the wait');h.sleeps.push(ms);if(h.sleeps.length===3)controller.abort();};
    assert.equal(await runHouseBots(h.deps,controller.signal),0);
    assert.deepEqual(h.sleeps,[expected,expected,expected]);
    assert.equal(most,1);
    assert.equal(h.api.count('markets'),3);
  }
  // A sleep that rejects on abort still stops cleanly.
  const r=setup();
  const controller=new AbortController();
  r.deps.sleep=async()=>{controller.abort();throw new DOMException('aborted','AbortError');};
  assert.equal(await runHouseBots(r.deps,controller.signal),0);
});

test('never logs secrets',()=>{
  assert.ok(everyLine.length>20);
  const text=everyLine.map(line=>JSON.stringify(line)).join('\n');
  const all=[...secrets,...secretSources.flatMap(source=>source())];
  assert.ok(all.length>secrets.length,'the API issued tokens and saw transactions');
  for(const secret of all)assert.ok(!text.includes(secret),`a log line contains a secret (${secret.slice(0,6)}…)`);
});
