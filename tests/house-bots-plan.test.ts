import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {Keypair} from '@solana/web3.js';
import {BYTE_USDC_MINT} from '../src/markets/byte/program.js';
import {betFlip,idempotencyKey,planBets,type PlanSettings} from '../src/house-bots/plan.js';

const NOW=Date.parse('2026-12-07T12:00:00Z');
const wallets={a:Keypair.generate().publicKey.toBase58(),b:Keypair.generate().publicKey.toBase58()};
const settings:PlanSettings={amount:null,closeMarginMs:20_000};
const identity=(seed:string)=>createHash('sha256').update(seed).digest('hex');
/** A feed entry with the shape of GET /api/plot/v1/markets that the bots should bet on. */
const market=(id:string,over:Record<string,unknown>={})=>({
  id:`b1:${id}`,broadcasterId:'b1',predictionId:id,operatorManaged:true,providerId:'byte-usdc-devnet',
  asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},marketIdentity:identity(id),title:`Market ${id}`,gameId:'21779',gameName:'League of Legends',
  options:[{id:'0',label:'Yes',stake:'0',optionIndex:0},{id:'1',label:'No',stake:'0',optionIndex:1}],
  twitchStatus:'open',chainStatus:'open',venue:{by:'Byte',account:'market-account',minBet:'100000',maxBet:'50000000',maxPool:'1000000000'},
  closesAt:new Date(NOW+300_000).toISOString(),timeoutAt:new Date(NOW+3_600_000).toISOString(),...over,
});
const ids=(bets:{marketId:string}[])=>[...new Set(bets.map(bet=>bet.marketId))].sort();

test('selects LoL Byte markets of operator and streamer and ignores the rest',()=>{
  const two=market('x').options;
  const feed=[
    market('operator',{operatorManaged:true,closesAt:new Date(NOW+200_000).toISOString()}),
    market('streamer',{operatorManaged:false,closesAt:new Date(NOW+100_000).toISOString()}),
    market('plot',{providerId:'solana-devnet',asset:{id:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE',symbol:'PLOT',decimals:0}}),
    market('other-mint',{asset:{id:'So11111111111111111111111111111111111111112',symbol:'USDC',decimals:6}}),
    market('other-game',{gameId:'509658'}),
    market('no-game',{gameId:null}),
    market('locked',{twitchStatus:'locked'}),
    market('chain-locked',{chainStatus:'locked'}),
    market('no-view',{chainStatus:null,venue:null}),
    market('no-venue',{venue:null}),
    market('other-venue',{venue:{...market('x').venue,by:'Other'}}),
    market('one-option',{options:[two[0]]}),
    market('three-options',{options:[...two,{id:'2',label:'Maybe',stake:'0',optionIndex:2}]}),
    market('null-index',{options:[two[0],{...two[1],optionIndex:null}]}),
    market('same-index',{options:[two[0],{...two[1],optionIndex:0}]}),
    market('bad-identity',{marketIdentity:'not-hex'}),
    null,'garbage',{id:'b1:empty'},42,
  ];
  const {bets,skips}=planBets(feed,wallets,settings,NOW);
  assert.deepEqual(skips,[]);
  assert.deepEqual(ids(bets),['b1:operator','b1:streamer']);
  // Closest close first, and a before b inside each market.
  assert.deepEqual(bets.map(bet=>[bet.marketId,bet.bot]),[['b1:streamer','a'],['b1:streamer','b'],['b1:operator','a'],['b1:operator','b']]);
  assert.deepEqual(planBets([],wallets,settings,NOW),{bets:[],skips:[]});
});

test('skips markets inside the close margin and clamps the margin to 16 s',()=>{
  const feed=[market('at-margin',{closesAt:new Date(NOW+16_000).toISOString()}),market('past-margin',{closesAt:new Date(NOW+16_001).toISOString()}),market('closed',{closesAt:new Date(NOW-1).toISOString()})];
  assert.deepEqual(ids(planBets(feed,wallets,{amount:null,closeMarginMs:16_000},NOW).bets),['b1:past-margin']);
  assert.deepEqual(ids(planBets(feed,wallets,{amount:null,closeMarginMs:20_000},NOW).bets),[]);
});

test('puts the two bots on opposite options, the same for any feed order',()=>{
  const feed=Array.from({length:8},(_,i)=>market(`m${i}`,{options:[{id:'0',label:'Yes',stake:'0',optionIndex:3},{id:'1',label:'No',stake:'0',optionIndex:1}]}));
  const shuffled=[...feed].reverse().map(entry=>({...entry,options:[...entry.options].reverse()}));
  const pick=(bets:ReturnType<typeof planBets>['bets'])=>Object.fromEntries(bets.map(bet=>[`${bet.marketId}:${bet.bot}`,bet.option]));
  const first=planBets(feed,wallets,settings,NOW).bets,second=planBets(shuffled,wallets,settings,NOW).bets;
  assert.equal(first.length,16);
  assert.deepEqual(pick(first),pick(second));
  for(const entry of feed){
    const a=first.find(bet=>bet.marketId===entry.id&&bet.bot==='a')!,b=first.find(bet=>bet.marketId===entry.id&&bet.bot==='b')!;
    assert.deepEqual([a.option,b.option].sort(),[1,3]);
    assert.equal(a.option,betFlip(entry.marketIdentity)===0?1:3);
  }
});

test('alternates which bot takes the lower option across markets',()=>{
  const identities=Array.from({length:64},()=>randomBytes(32).toString('hex'));
  for(const value of identities)assert.equal(betFlip(value),createHash('sha256').update(Buffer.from(value,'hex')).digest()[0]&1);
  const feed=identities.map((value,i)=>market(`r${i}`,{marketIdentity:value}));
  const lower=planBets(feed,wallets,settings,NOW).bets.filter(bet=>bet.bot==='a').map(bet=>bet.option===0);
  assert.equal(lower.length,64);
  assert.ok(lower.includes(true)&&lower.includes(false),'bot a takes the lower option in some markets and the higher one in others');
});

test('bets minBet by default or the configured amount, and skips out-of-limit markets',()=>{
  const byDefault=planBets([market('d')],wallets,settings,NOW);
  assert.deepEqual(byDefault.bets.map(bet=>bet.amount),[100_000n,100_000n]);
  const configured=planBets([market('c')],wallets,{...settings,amount:250_000n},NOW);
  assert.deepEqual(configured.bets.map(bet=>bet.amount),[250_000n,250_000n]);

  const venue=market('x').venue;
  const below=planBets([market('below')],wallets,{...settings,amount:99_999n},NOW);
  const above=planBets([market('above',{venue:{...venue,maxBet:'200000'}})],wallets,{...settings,amount:200_001n},NOW);
  const full=planBets([market('full',{venue:{...venue,maxPool:'1000000'},options:[{id:'0',label:'Yes',stake:'600000',optionIndex:0},{id:'1',label:'No',stake:'300001',optionIndex:1}]})],wallets,settings,NOW);
  // Both bots bet the amount: the pool needs room for two, or the market would end up on one side.
  const one=planBets([market('one',{venue:{...venue,maxPool:'1000000'},options:[{id:'0',label:'Yes',stake:'600000',optionIndex:0},{id:'1',label:'No',stake:'200001',optionIndex:1}]})],wallets,{...settings,amount:100_000n},NOW);
  const fits=planBets([market('fits',{venue:{...venue,maxPool:'1000000'},options:[{id:'0',label:'Yes',stake:'600000',optionIndex:0},{id:'1',label:'No',stake:null,optionIndex:1}]})],wallets,{...settings,amount:200_000n},NOW);
  for(const [plan,marketId] of [[below,'b1:below'],[above,'b1:above'],[full,'b1:full'],[one,'b1:one']] as const){
    assert.deepEqual(plan.bets,[]);
    assert.equal(plan.skips.length,1);
    assert.equal(plan.skips[0].marketId,marketId);
    assert.equal(plan.skips[0].reason,'limit');
    assert.match(plan.skips[0].detail,/\d/);
  }
  assert.deepEqual(one.skips[0].detail,'amount=100000 minBet=100000 maxBet=50000000 room=199999');
  assert.deepEqual(fits.bets.map(bet=>bet.amount),[200_000n,200_000n]);
});

test('needs room only for the bots that have not finished with the market',()=>{
  const venue=market('x').venue;
  // Room for one bet of 100000: bot b already bet here.
  const tight=market('tight',{venue:{...venue,maxPool:'1000000'},options:[{id:'0',label:'Yes',stake:'600000',optionIndex:0},{id:'1',label:'No',stake:'299999',optionIndex:1}]});
  const done=(settled:Record<string,string[]>)=>(bot:'a'|'b',marketId:string)=>settled[marketId]?.includes(bot)??false;
  const both=planBets([tight],wallets,settings,NOW);
  assert.deepEqual([both.bets,both.skips.map(skip=>skip.detail)],[[],['amount=100000 minBet=100000 maxBet=50000000 room=100001']]);
  const onlyA=planBets([tight],wallets,settings,NOW,done({'b1:tight':['b']}));
  assert.deepEqual(onlyA.skips,[]);
  const free=planBets([market('tight')],wallets,settings,NOW).bets.find(bet=>bet.bot==='a')!;
  assert.deepEqual(onlyA.bets.map(bet=>[bet.bot,bet.option]),[['a',free.option]]);
  // Still a limit when even one bet does not fit.
  const full=market('full',{venue:{...venue,maxPool:'1000000'},options:[{id:'0',label:'Yes',stake:'600000',optionIndex:0},{id:'1',label:'No',stake:'300001',optionIndex:1}]});
  assert.deepEqual(planBets([full],wallets,settings,NOW,done({'b1:full':['b']})).skips.map(skip=>skip.detail),['amount=100000 minBet=100000 maxBet=50000000 room=99999']);
  // Both finished: nothing planned and nothing to skip.
  assert.deepEqual(planBets([full,tight],wallets,settings,NOW,done({'b1:full':['a','b'],'b1:tight':['a','b']})),{bets:[],skips:[]});
});

test('derives the idempotency key from the market and the wallet',()=>{
  const value=identity('key');
  const key=idempotencyKey(value,wallets.a);
  assert.equal(key,`house-bot:v1:${value}:${wallets.a}`);
  assert.ok(key.length<=128);
  const [a,b]=planBets([market('key')],wallets,settings,NOW).bets;
  assert.equal(a.idempotencyKey,idempotencyKey(value,wallets.a));
  assert.equal(b.idempotencyKey,idempotencyKey(value,wallets.b));
  assert.notEqual(a.idempotencyKey,b.idempotencyKey);
  assert.deepEqual({marketIdentity:a.marketIdentity,marketAccount:a.marketAccount,title:a.title,closesAt:a.closesAt},{marketIdentity:value,marketAccount:'market-account',title:'Market key',closesAt:NOW+300_000});
});
