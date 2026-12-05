import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import bs58 from 'bs58';
import {Keypair,SystemInstruction,SystemProgram,Transaction,type Connection} from '@solana/web3.js';
import type {Accounts} from '../src/cloud/accounts.js';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {EnoughUsdcError,type OnrampOrder} from '../src/cloud/plot/onramp.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {DEVNET_GENESIS,associatedTokenAddress} from '../src/markets/byte/program.js';
import {MarketProviders} from '../src/markets/registry.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {fixtureProvider} from './fixtures/provider.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

type Bettor={wallet:string;token:string};
type Response={status:number;body:Record<string,unknown>};

async function harness(database:Database,accounts:Accounts){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(),transfers=new Set<string>();
  const topUps:{wallet:string;requiredUnits:bigint}[]=[];
  const funding:{next?:Error}={};
  // The fixture lands Byte instructions; the sponsor's SOL rent top-ups are credited here.
  const connection={
    ...fixture.connection,
    getBlockHeight:async()=>0,
    async sendRawTransaction(raw:Buffer|Uint8Array|number[],options?:unknown){
      const tx=Transaction.from(Buffer.from(raw as Uint8Array));
      if(!tx.instructions.length||!tx.instructions.every(ix=>ix.programId.equals(SystemProgram.programId)))return fixture.connection.sendRawTransaction(raw,options);
      for(const ix of tx.instructions){
        const {toPubkey,lamports}=SystemInstruction.decodeTransfer(ix),to=toPubkey.toBase58();
        fixture.state.balances[to]=(fixture.state.balances[to]??0n)+BigInt(lamports);
      }
      const signature=bs58.encode(tx.signature!);
      transfers.add(signature);
      return signature;
    },
    async getSignatureStatuses(signatures:string[],config?:unknown){
      if(signatures.every(signature=>transfers.has(signature)))return {context:{slot:1},value:signatures.map(()=>({slot:1,confirmations:null,err:null,confirmationStatus:'confirmed' as const}))};
      return fixture.connection.getSignatureStatuses(signatures,config);
    },
    async confirmTransaction(strategy:string|{signature:string},commitment?:unknown){
      const signature=typeof strategy==='string'?strategy:strategy.signature;
      if(transfers.has(signature))return {context:{slot:1},value:{err:null}};
      return fixture.connection.confirmTransaction(strategy,commitment);
    },
  };
  const byte=createByteUsdcProvider({database,key:fixture.key,env:{},fetch:fixture.fetch,runtime:{
    connection:connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:10_000_000n,maxPerUser:10n**12n,maxGlobal:10n**15n,maxAccountsPerUser:1_000,maxAccountsGlobal:1_000_000}},
  }});
  const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet'},
    topUpUsdc:async(wallet,_receiptEmail,requiredUnits):Promise<OnrampOrder>=>{
      topUps.push({wallet,requiredUnits});
      const failure=funding.next;
      delete funding.next;
      if(failure)throw failure;
      return {orderId:`order-${topUps.length}`,clientSecret:'test-secret',amountUsd:'3.10',amountUsdc:(Number(requiredUnits)/1e6).toString()};
    }});
  const app=cloudApp(database,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:'postgres://unused@localhost/test'},new MarketProviders(plot,[byte]));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plot/v1`;
  const post=async(path:string,token:string,body:unknown,key?:string):Promise<Response>=>{
    const response=await fetch(root+path,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as Record<string,unknown>};
  };
  /** A Byte market registered in Plot and created on Byte through the provider lifecycle. */
  const market=async(prediction:string)=>{
    const close=new Date(Date.now()+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,
    [database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
    await byte.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    fixture.state.markets.at(-1)!.closeMs=Date.now()+86_400_000;
    return twitchMarketHash('b1',prediction);
  };
  const bettor=async(usdc=1_000_000n):Promise<Bettor>=>{
    const wallet=Keypair.generate().publicKey.toBase58();
    fixture.state.balances[associatedTokenAddress(wallet)]=usdc;
    return {wallet,token:(await accounts.walletLogin(wallet)).token};
  };
  const prepared=async(who:Bettor,identity:string,amount='3000000')=>{
    const response=await post('/providers/byte-usdc-devnet/managed-intents',who.token,
      {wallet:who.wallet,operation:'place_prediction',parameters:{marketIdentity:identity,option:0,amount,sequence:'0'}},randomUUID());
    assert.equal(response.status,200,JSON.stringify(response.body));
    return response.body.id as string;
  };
  const onramp=(who:Bettor,prediction:string,intentId:string)=>post(`/markets/b1/${prediction}/actions/${intentId}/onramp`,who.token,{receiptEmail:'buyer@example.com'});
  const orders=async()=>(await database.query<{n:number}>('SELECT count(*)::int AS n FROM plot_private.market_funding_orders WHERE namespace=$1',[database.namespace])).rows[0].n;
  const close=()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return {topUps,funding,market,bettor,prepared,onramp,orders,close};
}

const expect=async(response:Promise<Response>,status:number,code?:string)=>{
  const {status:got,body}=await response;
  assert.equal(got,status,JSON.stringify(body));
  if(code)assert.equal(body.code,code);
};

test('a prepared Byte bet gets one card top-up order for its amount',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const identity=await h.market('topup');
    const who=await h.bettor();
    const intent=await h.prepared(who,identity,'3000000');
    const first=await h.onramp(who,'topup',intent);
    assert.equal(first.status,200,JSON.stringify(first.body));
    assert.equal(first.body.orderId,'order-1');
    assert.deepEqual(h.topUps,[{wallet:who.wallet,requiredUnits:3_000_000n}]);
    const again=await h.onramp(who,'topup',intent);
    assert.equal(again.status,200);
    assert.deepEqual(again.body,first.body);
    assert.equal(h.topUps.length,1);
  }finally{await h.close();}
}));

test('top-up rejects foreign, expired, other-market and other-program intents and closed markets',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const identity=await h.market('first');
    await h.market('second');
    const who=await h.bettor(),stranger=await h.bettor();

    const intent=await h.prepared(who,identity);
    await expect(h.onramp(stranger,'first',intent),404);
    await expect(h.onramp(who,'first',randomUUID()),404);
    await expect(h.onramp(who,'first','not-a-uuid'),404);
    await expect(h.onramp(who,'second',intent),409);

    const expired=await h.prepared(who,identity,'2000000');
    await database.pool.query("UPDATE plot_managed_intents SET expires_at=now()-interval '1 second' WHERE id=$1",[expired]);
    await expect(h.onramp(who,'first',expired),409);

    const foreign=await h.prepared(who,identity,'2500000');
    await database.pool.query("UPDATE plot_managed_intents SET program_id='11111111111111111111111111111111' WHERE id=$1",[foreign]);
    await expect(h.onramp(who,'first',foreign),422);

    await database.query("UPDATE plot_private.plot_twitch_markets SET closes_at=now() WHERE namespace=$1 AND prediction='first'",[database.namespace]);
    await expect(h.onramp(who,'first',intent),409);
    assert.equal(h.topUps.length,0);
    assert.equal(await h.orders(),0);
  }finally{await h.close();}
}));

test('enough USDC answers enough_usdc and releases the reservation',sqlOptions,()=>withDatabase(async(database,accounts)=>{
  const h=await harness(database,accounts);
  try{
    const identity=await h.market('enough');
    const who=await h.bettor(5_000_000n);
    const intent=await h.prepared(who,identity,'3000000');
    h.funding.next=new EnoughUsdcError();
    await expect(h.onramp(who,'enough',intent),409,'enough_usdc');
    assert.equal(await h.orders(),0);
    // Released: a later request can open an order for the same intent.
    const retry=await h.onramp(who,'enough',intent);
    assert.equal(retry.status,200,JSON.stringify(retry.body));
    assert.equal(h.topUps.length,2);
  }finally{await h.close();}
}));
