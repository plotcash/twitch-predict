import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Keypair,PublicKey,Transaction,type Connection} from '@solana/web3.js';
import type {Database} from '../src/cloud/database.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {payFinishedMarkets} from '../src/cloud/plot/twitch.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {ATA_PROGRAM,BYTE_PROGRAM,DEVNET_GENESIS,associatedTokenAddress,betAddress,buildPlaceBetToken} from '../src/markets/byte/program.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const GRACE_MS=600_000;
type Options={single?:boolean;failSend?:number};

async function harness(database:Database,o:Options={}){
  await initializeManagedIntents(database.pool);
  const fixture=byteFixture(),clock={now:Date.now()},sponsor=Keypair.generate(),sent:string[]=[];
  // Counts every transaction Plot sends; `failSend` makes that call (1-based) fail before it reaches the fixture.
  const connection=Object.assign(Object.create(null),fixture.connection,{
    async sendRawTransaction(raw:Buffer){
      sent.push('tx');
      if(o.failSend===sent.length)throw new Error('rpc unavailable');
      return fixture.connection.sendRawTransaction(raw);
    },
  });
  const provider=createByteUsdcProvider({database,key:fixture.key,env:{},fetch:fixture.fetch,now:()=>clock.now,runtime:{connection:connection as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor,
    rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}}}});
  const key=(prediction:string)=>[database.namespace,'b1',prediction];
  const market=async(prediction:string)=>{
    const close=new Date(clock.now+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,$2,$3,'streamer-wallet','["o1","o2"]',$4,$5,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet')`,[...key(prediction),close,new Date(close.getTime()+3_600_000)]);
    const pm=await provider.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    return fixture.state.markets.find(entry=>entry.id===pm)!;
  };
  /** A bet the bettor signs and lands, stored as the managed intent Plot verified. */
  const bet=async(bettor:Keypair,account:string,option:number,amount:bigint,nonce:bigint)=>{
    const wallet=bettor.publicKey.toBase58(),ix=buildPlaceBetToken({market:account,bettor:wallet,option,amount,nonce,minWeight:0n});
    fixture.state.balances[associatedTokenAddress(wallet)]=(fixture.state.balances[associatedTokenAddress(wallet)]??0n)+amount;
    const tx=new Transaction({feePayer:bettor.publicKey,...await fixture.connection.getLatestBlockhash()}).add(ix);
    tx.sign(bettor);
    await fixture.connection.sendRawTransaction(tx.serialize());
    await database.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status)
      VALUES($1,'user',$2,'hash',$3,'place_prediction',$4,$5,$6,now(),now()+interval '5 minutes','confirmed')`,
    [randomUUID(),randomUUID(),wallet,BYTE_PROGRAM,ix.data.toString('base64'),JSON.stringify(ix.keys.map(entry=>({pubkey:entry.pubkey.toBase58(),isSigner:entry.isSigner,isWritable:entry.isWritable})))]);
    return betAddress(account,wallet,nonce);
  };
  const settle=async(prediction:string,agoMs:number)=>{
    await database.query('UPDATE plot_private.plot_twitch_markets SET phase=$4,chain_settled_at=$5 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[...key(prediction),'resolved',new Date(clock.now-agoMs)]);
  };
  const payOut=(prediction:string,single=o.single??false)=>provider.lifecycle.payOut!('b1',prediction,{single,canRun:async()=>true});
  const open=(address:string)=>fixture.state.accounts.has(address);
  /** The transactions Plot sent, in order, as the fixture recorded them. */
  const plotTransactions=()=>[...fixture.state.transactions.values()].map(tx=>tx.transaction.message as unknown as {accountKeys:PublicKey[];instructions:{programIdIndex:number;accounts:number[];data:string}[]})
    .filter(message=>message.accountKeys[0].equals(sponsor.publicKey));
  return {fixture,connection,clock,provider,sponsor,sent,market,bet,settle,payOut,open,plotTransactions,key};
}

test('within 10 minutes of settlement it reports the open bets and sends nothing',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('early');
  const a=await h.bet(Keypair.generate(),m.chain.market,0,1_000_000n,0n),b=await h.bet(Keypair.generate(),m.chain.market,1,500_000n,0n);
  Object.assign(m,{status:'resolved',winner:0});
  await h.settle('early',GRACE_MS-60_000);
  assert.equal(await h.payOut('early'),2);
  assert.equal(h.sent.length,0);
  assert.ok(h.open(a)&&h.open(b));
}));

test('after 10 minutes the sponsor pays the fee and each bettor receives their own payout',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('late');
  const winner=Keypair.generate(),loser=Keypair.generate();
  const a=await h.bet(winner,m.chain.market,0,1_000_000n,0n),b=await h.bet(loser,m.chain.market,1,500_000n,0n);
  Object.assign(m,{status:'resolved',winner:0});
  await h.settle('late',GRACE_MS+1);
  const winnerAta=associatedTokenAddress(winner.publicKey.toBase58()),loserAta=associatedTokenAddress(loser.publicKey.toBase58());
  const sponsor=h.sponsor.publicKey.toBase58(),before={...h.fixture.state.balances};
  assert.equal(await h.payOut('late'),0);
  assert.ok(!h.open(a)&&!h.open(b));
  const txs=h.plotTransactions();
  assert.equal(txs.length,1,'up to 4 bets per transaction');
  const programs=txs[0].instructions.map(ix=>txs[0].accountKeys[ix.programIdIndex].toBase58());
  assert.deepEqual(programs,[ATA_PROGRAM,BYTE_PROGRAM,ATA_PROGRAM,BYTE_PROGRAM]);
  for(const ix of txs[0].instructions.filter(entry=>txs[0].accountKeys[entry.programIdIndex].toBase58()===BYTE_PROGRAM)){
    // ClaimToken: the bettor and the rent payer are the bet's owner, never the sponsor.
    const keys=ix.accounts.map(index=>txs[0].accountKeys[index].toBase58());
    assert.ok([winner,loser].some(k=>keys[4]===k.publicKey.toBase58()&&keys[6]===keys[4]));
    assert.ok(!keys.includes(sponsor));
  }
  // The whole pool goes to the winner's token account; the sponsor only pays the fee.
  const balances=h.fixture.state.balances;
  assert.equal(balances[winnerAta]-(before[winnerAta]??0n),1_500_000n);
  assert.equal(balances[loserAta]??0n,before[loserAta]??0n);
  assert.equal(balances[sponsor],-5_000n);
  const winnerWallet=winner.publicKey.toBase58();
  assert.equal(balances[winnerWallet]-before[winnerWallet],1_906_800n,'bet rent back to the bettor');
}));

test('single sends one bet per transaction',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{single:true});
  const m=await h.market('single');
  const bettor=Keypair.generate();
  await h.bet(bettor,m.chain.market,0,1_000_000n,0n);
  await h.bet(bettor,m.chain.market,0,200_000n,1n);
  await h.bet(Keypair.generate(),m.chain.market,1,300_000n,0n);
  Object.assign(m,{status:'invalid'});
  await h.settle('single',GRACE_MS+1);
  assert.equal(await h.payOut('single'),0);
  const txs=h.plotTransactions();
  assert.equal(txs.length,3);
  for(const tx of txs)assert.equal(tx.instructions.filter(ix=>tx.accountKeys[ix.programIdIndex].toBase58()===BYTE_PROGRAM).length,1);
  assert.equal(h.fixture.state.balances[associatedTokenAddress(bettor.publicKey.toBase58())],1_200_000n,'refund to the bettor');
}));

test('with no open bets it owes nothing and payFinishedMarkets settles the payouts',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('empty');
  Object.assign(m,{status:'invalid'});
  await h.settle('empty',0);
  assert.equal(await h.payOut('empty'),0);
  await payFinishedMarkets(database.pool,database.namespace,h.provider.lifecycle);
  const {rows}=await database.query('SELECT payouts_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',h.key('empty'));
  assert.ok(rows[0].payouts_settled_at);
  assert.equal(h.sent.length,0);
}));

test('a failed transaction does not stop the others',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database,{single:true,failSend:1});
  const m=await h.market('failure');
  const first=await h.bet(Keypair.generate(),m.chain.market,0,1_000_000n,0n),second=await h.bet(Keypair.generate(),m.chain.market,0,400_000n,0n);
  Object.assign(m,{status:'resolved',winner:0});
  await h.settle('failure',GRACE_MS+1);
  await assert.rejects(h.payOut('failure'),/rpc unavailable/);
  assert.equal(h.sent.length,2);
  assert.equal([first,second].filter(h.open).length,1);
  assert.equal(await h.payOut('failure'),0);
}));

test('settle_pending is cleared when the market leaves that state and alerts again if it returns',sqlOptions,()=>withDatabase(async database=>{
  const h=await harness(database);
  const m=await h.market('reopen');
  await h.bet(Keypair.generate(),m.chain.market,0,1_000_000n,0n);
  Object.assign(m,{status:'invalid',chainStatus:'open'});
  await h.settle('reopen',GRACE_MS+1);
  const logged:string[]=[],originalLog=console.error,originalGet=h.connection.getAccountInfo;
  console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  const alerts=(event:string)=>logged.map(line=>JSON.parse(line) as {event:string}).filter(alert=>alert.event===event).length;
  try{
    assert.equal(await h.payOut('reopen'),1);
    assert.equal(await h.payOut('reopen'),1);
    assert.equal(alerts('byte_settle_pending'),1,'once while the market stays open on-chain');
    h.connection.getAccountInfo=async(address:PublicKey|string,commitment?:unknown)=>{
      const account=await originalGet(address,commitment);
      if(account&&(typeof address==='string'?address:address.toBase58())===m.chain.market){
        const data=Buffer.from(account.data);data[0]^=1;return {...account,data};
      }
      return account;
    };
    assert.equal(await h.payOut('reopen'),1);
    assert.equal(alerts('byte_account_undecodable'),1);
    h.connection.getAccountInfo=originalGet;
    assert.equal(await h.payOut('reopen'),1);
    assert.equal(alerts('byte_settle_pending'),2,'alerted again after leaving and returning to the state');
  }finally{console.error=originalLog;}
}));
