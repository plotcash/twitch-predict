import {test} from 'node:test';
import assert from 'node:assert/strict';
import {balanceError,bountyOf,msUntilClose,parseLimits,parseMarkets,parseUsdc,providerSkip,stakeOf,topUpUnits,units,usdcStakeLabel,winReceiptError,type LiveMarket} from './live/markets.js';

// Same shape as the markets `/api/plot/v1/markets` sends (tests/byte-usdc-bet.e2e.ts).
const usdcAsset={id:'usdc',symbol:'USDC',decimals:6};
const byteMarket=(id:string,fields:Record<string,unknown>={})=>({id:`byte:${id}`,broadcasterId:'byte',broadcasterLogin:'bytecaster',broadcasterName:'Bytecaster',predictionId:id,marketIdentity:'a'.repeat(64),title:`USDC market ${id}?`,options:[{id:'yes',label:'Sí',optionIndex:0,stake:'4000000'},{id:'no',label:'No',optionIndex:1,stake:'6000000'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:0,streamerBps:0,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T20:30:00Z',timeoutAt:'2100-01-02T00:00:00Z',providerId:'byte-usdc-devnet',asset:usdcAsset,venue:{by:'Byte',account:'Venue1111',minBet:'100000',maxBet:'25000000',maxPool:'500000000'},incentives:{canAdd:true,backedOutcomeId:'yes',options:[{outcomeId:'yes',amount:'500000',backers:1}]},...fields});
const plotMarket=(fields:Record<string,unknown>={})=>({id:'plot:round',broadcasterId:'plot',broadcasterLogin:'plotcaster',broadcasterName:'Plotcaster',predictionId:'round',marketIdentity:'c'.repeat(64),title:'PLOT market?',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'100'},{id:'no',label:'No',optionIndex:1,stake:'100'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z',providerId:'solana-devnet',asset:{id:'PLOT',symbol:'PLOT',decimals:0},...fields});
const one=(body:Record<string,unknown>)=>{const [m]=parseMarkets({markets:[body]});assert.ok(m);return m;};

test('providerSkip skips the Byte flow on a PLOT market',()=>{
  const expected='Byte flow skipped: plot.cash created a solana-devnet market (PLOT_MARKET_PROVIDER is not byte-usdc-devnet)';
  assert.equal(providerSkip(one(plotMarket()),'byte-usdc-devnet'),expected);
  assert.equal(providerSkip(one(plotMarket({providerId:undefined})),'byte-usdc-devnet'),expected);
  assert.equal(providerSkip(one(byteMarket('a')),'byte-usdc-devnet'),null);
});

test('providerSkip skips the PLOT flow on a Byte market',()=>{
  assert.equal(providerSkip(one(byteMarket('a')),'solana-devnet'),'PLOT flow skipped: plot.cash created a byte-usdc-devnet market; run byte-live instead');
  assert.equal(providerSkip(one(plotMarket()),'solana-devnet'),null);
  assert.equal(providerSkip(one(plotMarket({providerId:null})),'solana-devnet'),null);
});

test('parseMarkets keeps providerId, venue, incentives, closesAt and optionIndex and drops invalid entries',()=>{
  const markets=parseMarkets({markets:[byteMarket('a'),{title:'no id',options:[]},{id:'x',title:'no options'},null,'junk',plotMarket({venue:null,incentives:null})]});
  assert.deepEqual(markets,[
    {id:'byte:a',title:'USDC market a?',providerId:'byte-usdc-devnet',chainStatus:'open',closesAt:'2100-01-01T20:30:00Z',
      options:[{id:'yes',label:'Sí',stake:'4000000',optionIndex:0},{id:'no',label:'No',stake:'6000000',optionIndex:1}],
      venue:{account:'Venue1111'},incentives:{canAdd:true,backedOutcomeId:'yes',options:[{outcomeId:'yes',amount:'500000'}]}},
    {id:'plot:round',title:'PLOT market?',providerId:'solana-devnet',chainStatus:'open',closesAt:'2100-01-01T00:00:00Z',
      options:[{id:'yes',label:'Sí',stake:'100',optionIndex:0},{id:'no',label:'No',stake:'100',optionIndex:1}],venue:null,incentives:null},
  ]);
  const sparse=one({id:'m',options:[{id:'yes'},{label:'no id'}],chainStatus:null});
  assert.deepEqual(sparse,{id:'m',title:null,providerId:null,chainStatus:null,closesAt:null,options:[{id:'yes',label:null,stake:null,optionIndex:null}],venue:null,incentives:null});
  for(const body of [null,undefined,'x',{},{markets:'x'},[]])assert.deepEqual(parseMarkets(body),[]);
});

test('parseMarkets reports canAdd false when incentives are off',()=>{
  const m=one(byteMarket('off',{incentives:{canAdd:false,backedOutcomeId:'yes',options:[]}}));
  assert.deepEqual(m.incentives,{canAdd:false,backedOutcomeId:'yes',options:[]});
  assert.equal(bountyOf(m,'yes'),0n);
});

test('parseLimits reads the bounty sheet limits in USDC units',()=>{
  assert.deepEqual(parseLimits('Min 0.5 USDC · Max 25 USDC'),{min:500_000n,max:25_000_000n});
  assert.deepEqual(parseLimits('Min 1 USDC · Max 1,000.25 USDC'),{min:1_000_000n,max:1_000_250_000n});
  assert.throws(()=>parseLimits('Loading bounty limits…'),/bounty limits/);
});

test('bountyOf and stakeOf read option totals',()=>{
  const m=one(byteMarket('a'));
  assert.equal(bountyOf(m,'yes'),500_000n);
  assert.equal(bountyOf(m,'no'),0n);
  assert.equal(stakeOf(m,'Sí'),4_000_000n);
  assert.equal(stakeOf(m,'No'),6_000_000n);
  const empty=one(byteMarket('b',{options:[{id:'yes',label:'Sí',optionIndex:0,stake:null},{id:'no',label:'No',optionIndex:1,stake:'0'}],incentives:null}));
  assert.equal(stakeOf(empty,'Sí'),0n);
  assert.equal(stakeOf(empty,'No'),0n);
  assert.equal(stakeOf(empty,'Maybe'),0n);
  assert.equal(bountyOf(empty,'yes'),0n);
});

test('usdcStakeLabel matches the card label',()=>{
  assert.equal(usdcStakeLabel('1'),'you bet 1 USDC');
  assert.equal(usdcStakeLabel('0.25'),'you bet 0.25 USDC');
  assert.equal(usdcStakeLabel('1000.5'),'you bet 1,000.5 USDC');
  assert.equal(units('0.8',6),800_000n);
  assert.throws(()=>units('1.0000001',6));
  assert.throws(()=>units('abc',6));
});

test('msUntilClose leaves the margin and never goes negative',()=>{
  const closesAt='2100-01-01T00:05:00Z',now=Date.parse('2100-01-01T00:00:00Z');
  const m={...one(byteMarket('a')),closesAt} satisfies LiveMarket;
  assert.equal(msUntilClose(m,now,30_000),270_000);
  assert.equal(msUntilClose(m,now+290_000,30_000),0);
  assert.equal(msUntilClose(m,now+400_000,0),0);
  assert.equal(msUntilClose({...m,closesAt:null},now,0),0);
});

test('parseUsdc reads signed USDC amounts including U+2212',()=>{
  assert.equal(parseUsdc('+0.8 USDC'),800_000n);
  assert.equal(parseUsdc('-1 USDC'),-1_000_000n);
  assert.equal(parseUsdc('−1 USDC'),-1_000_000n);
  assert.equal(parseUsdc(' 1,000.5 USDC\n'),1_000_500_000n);
  assert.equal(parseUsdc('0 USDC'),0n);
  assert.throws(()=>parseUsdc('1 PLOT'),/USDC/);
  assert.throws(()=>parseUsdc('Pending'),/USDC/);
});

test('winReceiptError accepts net = payout − stake > 0 and rejects the rest',()=>{
  assert.equal(winReceiptError({stake:1_000_000n,payout:1_800_000n,net:800_000n},1_000_000n),null);
  assert.match(winReceiptError({stake:500_000n,payout:1_800_000n,net:1_300_000n},1_000_000n)??'',/Your bet.*0\.5 USDC.*1 USDC/);
  assert.match(winReceiptError({stake:1_000_000n,payout:1_800_000n,net:700_000n},1_000_000n)??'',/Net/);
  assert.match(winReceiptError({stake:1_000_000n,payout:1_000_000n,net:0n},1_000_000n)??'',/positive/);
  assert.match(winReceiptError({stake:1_000_000n,payout:900_000n,net:-100_000n},1_000_000n)??'',/positive/);
});

test('balanceError reports the USDC difference',()=>{
  assert.equal(balanceError(5_000_000n,5_000_000n),null);
  assert.equal(balanceError(5_000_000n,4_500_000n),'USDC balance did not return: expected 5 USDC, got 4.5 USDC (-0.5 USDC)');
  assert.equal(balanceError(5_000_000n,6_250_000n),'USDC balance did not return: expected 5 USDC, got 6.25 USDC (+1.25 USDC)');
});

test('topUpUnits reads the USDC a card top-up delivers from the Pay by card sheet',()=>{
  assert.equal(topUpUnits('You need 1.5 more USDC for this bet. Crossmint charges your card (fees included) and sends the USDC to your Plot wallet on Solana Devnet.'),1_500_000n);
  assert.equal(topUpUnits('You need 0.000001 more USDC for this bet.'),1n);
  assert.equal(topUpUnits('You need 1,000 more USDC for this bet.'),1_000_000_000n);
  assert.throws(()=>topUpUnits('Waiting for your USDC…'),/top-up amount/);
});
