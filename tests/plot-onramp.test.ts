import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {createOnrampOrder,createUsdcTopUpOrder,packageUsd,topUpUnits,usdcBalanceUnits} from '../src/cloud/plot/onramp.js';
import type {CrossmintConfig} from '../src/crossmint-session.js';

const config:CrossmintConfig={clientApiKey:'ck_staging_x',serverApiKey:'sk_staging_x',projectId:'p',environment:'staging'};
const wallet=Keypair.generate().publicKey.toBase58();

test('package prices map to the USD amount the purchase will charge in USDC',()=>{
  assert.equal(packageUsd('plot-1000'),'1.00');assert.equal(packageUsd('plot-5000'),'5.00');
});

test('the order delivers exactly the package USDC by card to the account wallet and shows Crossmint\'s total',async()=>{
  let seen:{url:string;init:RequestInit}|undefined;
  const request=(async(url:string|URL,init?:RequestInit)=>{seen={url:String(url),init:init!};return new Response(JSON.stringify({order:{orderId:'ord-1',quote:{totalPrice:{amount:'3.15',currency:'usd'}}},clientSecret:'secret-1'}),{status:200});}) as typeof fetch;
  assert.deepEqual(await createOnrampOrder(config,{wallet,package:'plot-3000',receiptEmail:'buyer@example.com',balanceUnits:0n},request),{orderId:'ord-1',clientSecret:'secret-1',amountUsd:'3.15',amountUsdc:'3'});
  assert.equal(seen!.url,'https://staging.crossmint.com/api/2022-06-09/orders');
  assert.equal((seen!.init.headers as Record<string,string>)['X-API-KEY'],'sk_staging_x');
  assert.deepEqual(JSON.parse(String(seen!.init.body)),{recipient:{walletAddress:wallet},lineItems:[{tokenLocator:'solana:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',executionParameters:{mode:'exact-out',amount:'3'}}],payment:{method:'card',currency:'usd',receiptEmail:'buyer@example.com'}});
});

test('Crossmint errors and malformed responses surface as errors',async()=>{
  const reply=(status:number,body:unknown)=>(async()=>new Response(JSON.stringify(body),{status})) as unknown as typeof fetch;
  await assert.rejects(createOnrampOrder(config,{wallet,package:'plot-1000',receiptEmail:'buyer@example.com',balanceUnits:0n},reply(400,{message:'Unsupported country'})),/Unsupported country/);
  await assert.rejects(createOnrampOrder(config,{wallet,package:'plot-1000',receiptEmail:'buyer@example.com',balanceUnits:0n},reply(200,{order:{}})),/invalid/);
  await assert.rejects(createOnrampOrder(config,{wallet,package:'plot-1000',receiptEmail:'nope',balanceUnits:0n},reply(200,{})),/Invalid email for the receipt\./);
  await assert.rejects(createOnrampOrder(config,{wallet,package:'plot-1000',balanceUnits:0n} as never,reply(200,{})),/Invalid email for the receipt\./);
});

test('the top-up covers only what the wallet lacks, at least Crossmint\'s $1 minimum, and nothing when it can pay',async()=>{
  assert.equal(topUpUnits('plot-3000',0n),3_000_000n);
  assert.equal(topUpUnits('plot-3000',1_250_000n),1_750_000n);
  assert.equal(topUpUnits('plot-1000',500_000n),1_000_000n);
  assert.equal(topUpUnits('plot-1000',1_000_000n),null);
  let body:unknown;
  const request=(async(_url:string|URL,init?:RequestInit)=>{body=JSON.parse(String(init!.body));return new Response(JSON.stringify({order:{orderId:'o',quote:{totalPrice:{amount:'1.9',currency:'usd'}}},clientSecret:'s'}),{status:200});}) as typeof fetch;
  assert.equal((await createOnrampOrder(config,{wallet,package:'plot-3000',receiptEmail:'buyer@example.com',balanceUnits:1_250_000n},request)).amountUsdc,'1.75');
  assert.equal((body as {lineItems:{executionParameters:{amount:string}}[]}).lineItems[0].executionParameters.amount,'1.75');
  await assert.rejects(createOnrampOrder(config,{wallet,package:'plot-1000',receiptEmail:'buyer@example.com',balanceUnits:2_000_000n},request),/enough/);
});

test('the wallet USDC balance adds up its devnet USDC token accounts',async()=>{
  const connection={getParsedTokenAccountsByOwner:async()=>({context:{slot:1},value:[{account:{data:{parsed:{info:{tokenAmount:{amount:'700000'}}}}}},{account:{data:{parsed:{info:{tokenAmount:{amount:'300000'}}}}}}]})} as never;
  assert.equal(await usdcBalanceUnits(connection,wallet),1_000_000n);
});

test('USDC checkout can fund a server-calculated target independently of PLOT packages',async()=>{
  let delivered:string|undefined;
  const request:typeof fetch=async(_url,init)=>{
    const body=JSON.parse(String(init?.body));
    assert.equal(body.recipient.walletAddress,wallet);
    delivered=body.lineItems[0].executionParameters.amount;
    return Response.json({order:{orderId:'byte-funding',quote:{totalPrice:{amount:'2.78',currency:'usd'}}},clientSecret:'secret'});
  };
  const funding={wallet,receiptEmail:'buyer@example.com',balanceUnits:125_000n,requiredUnits:2_625_001n};
  const result=await createUsdcTopUpOrder(config,funding,request);
  assert.equal(result.amountUsdc,'2.500001');
  assert.equal(delivered,'2.500001');
  await assert.rejects(createUsdcTopUpOrder(config,{...funding,balanceUnits:funding.requiredUnits},async()=>{
    assert.fail('A funded wallet must not create a checkout order');
  }),/enough/);
});
