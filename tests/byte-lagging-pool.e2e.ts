// PR demo for #175: a confirmed bet Byte's index has not counted yet, against the real cloudApp and Byte provider over the fake Byte and RPC.
import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {Keypair,Transaction,type Connection} from '@solana/web3.js';
import {cloudApp} from '../src/cloud/app.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {reconcileTwitchMarket} from '../src/cloud/plot/twitch.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {DEVNET_GENESIS,associatedTokenAddress,buildPlaceBetToken} from '../src/markets/byte/program.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

const shots='test-results/issue';
const noHorizontalScroll=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);

test('a bet Byte has not indexed yet shows in the pool and the market resolves instead of being canceled as empty',async({page})=>{
  test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
  await mkdir(shots,{recursive:true});
  await withDatabase(async database=>{
    await initializeManagedIntents(database.pool);
    // Byte's index misses every bet and its chain-sync fails, as when its RPC answered 429 on 2026-12-09.
    const fixture=byteFixture({lagIndex:'stuck'}),clock={now:Date.now()};
    const byte=createByteUsdcProvider({database,key:fixture.key,env:{},fetch:fixture.fetch,now:()=>clock.now,runtime:{
      connection:fixture.connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
      rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}},
    }});
    const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet',network:'devnet'}});
    const providers=new MarketProviders(plot,[byte]);

    const prediction='lagging-pool',close=new Date(Date.now()+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,broadcaster_login,broadcaster_name)
      VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Live byte resolve','{"o1":"Sí","o2":"No"}'::jsonb,'byte-usdc-devnet','ramitapai','ramitapai')`,
    [database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
    const pm=await byte.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    const market=fixture.state.markets.find(entry=>entry.id===pm)!;
    market.closeMs=close.getTime();

    // Two viewers bet on-chain (1 USDC on Sí, 0.5 USDC on No) and Plot verified both.
    for(const [option,amount] of [[0,1_000_000n],[1,500_000n]] as const){
      const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
      const ix=buildPlaceBetToken({market:market.chain.market,bettor:wallet,option,amount,nonce:0n,minWeight:0n});
      fixture.state.balances[associatedTokenAddress(wallet)]=amount;
      const tx=new Transaction({feePayer:bettor.publicKey,...await fixture.connection.getLatestBlockhash()}).add(ix);
      tx.sign(bettor);
      const signature=await fixture.connection.sendRawTransaction(tx.serialize());
      await database.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status,signature)
        VALUES($1,'user',$2,'hash',$3,'place_prediction',$4,$5,$6,now(),now()+interval '5 minutes','confirmed',$7)`,
      [randomUUID(),randomUUID(),wallet,ix.programId.toBase58(),ix.data.toString('base64'),JSON.stringify(ix.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable}))),signature]);
    }
    const byteSays=await (await fixture.fetch(`https://app.bytearena.fun/api/partner/markets/${pm}`,{headers:{authorization:`Bearer ${fixture.key}`}})).json() as {market:{pools:number[]}};
    expect(byteSays.market.pools).toEqual([0,0]);
    await marketViewRefresher(database,providers)();

    const server=createServer();
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
    const errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    try{
      type Item={id:string;chainStatus:string|null;options:{label:string;stake:string|null}[]};
      const items=(await (await fetch(`${base}/api/plot/v1/markets`)).json()).markets as Item[];
      const item=items.find(entry=>entry.id===`b1:${prediction}`)!;
      expect(item.chainStatus).toBe('open');
      expect(item.options.map(option=>option.stake)).toEqual(['1000000','500000']);

      // A signed-in viewer (the session is faked); config and markets come from the real server.
      const viewer='11111111111111111111111111111112';
      await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
      await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
      await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet:viewer,name:'Fixture',balance:0,bets:[],streamerChannels:[]}}));
      await page.route('**/api/plot/v1/account*',route=>route.fulfill({json:{wallet:viewer,balance:'0',readStatus:'finalized',positions:[]}}));
      await page.emulateMedia({reducedMotion:'reduce'});
      for(const width of [360,320]){
        await page.setViewportSize({width,height:740});
        await page.goto(base+'/app#markets');
        const card=page.locator('.phone-market').filter({hasText:'Live byte resolve'});
        await expect(card).toBeVisible();
        await expect(card).toContainText(/1\.5 USDC/);
        expect(await noHorizontalScroll(page)).toBe(true);
        await page.screenshot({path:`${shots}/byte-lagging-pool-${width}.png`});
      }
      expect(errors).toEqual([]);

      // The streamer picks Sí; at the close Plot resolves on Byte instead of voiding a market it thought empty.
      await database.query("UPDATE plot_private.plot_twitch_markets SET phase='resolved',winner='o1' WHERE namespace=$1 AND prediction=$2",[database.namespace,prediction]);
      const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,prediction]);
      clock.now=market.closeMs+4_000; // past the 3 s Byte cache
      expect(await reconcileTwitchMarket(database.pool,database.namespace,byte.lifecycle,rows[0] as Parameters<typeof reconcileTwitchMarket>[3],clock.now)).toBe('submitted');
      expect(fixture.state.calls).toContain(`POST /api/partner/markets/${pm}/resolve`);
      expect(fixture.state.calls).not.toContain(`POST /api/partner/markets/${pm}/invalidate`);
    }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  });
});

// #178: when Byte changes its market account layout, the log and /api/health alert and the close fails closed.
test('an undecodable Byte market account alerts in health and is never canceled as empty',async()=>{
  test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
  await withDatabase(async database=>{
    await initializeManagedIntents(database.pool);
    const fixture=byteFixture({lagIndex:'stuck'}),clock={now:Date.now()};
    const byte=createByteUsdcProvider({database,key:fixture.key,env:{},fetch:fixture.fetch,now:()=>clock.now,runtime:{
      connection:fixture.connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
      rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}},
    }});
    const providers=new MarketProviders(fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet',network:'devnet'}}),[byte]);
    const prediction='undecodable-account',close=new Date(Date.now()+600_000);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
      VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Undecodable layout','{"o1":"Sí","o2":"No"}'::jsonb,'byte-usdc-devnet')`,
    [database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
    const pm=await byte.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
    const market=fixture.state.markets.find(entry=>entry.id===pm)!;
    market.closeMs=close.getTime();
    const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
    const ix=buildPlaceBetToken({market:market.chain.market,bettor:wallet,option:0,amount:1_000_000n,nonce:0n,minWeight:0n});
    fixture.state.balances[associatedTokenAddress(wallet)]=1_000_000n;
    const tx=new Transaction({feePayer:bettor.publicKey,...await fixture.connection.getLatestBlockhash()}).add(ix);
    tx.sign(bettor);
    const signature=await fixture.connection.sendRawTransaction(tx.serialize());
    await database.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status,signature)
      VALUES($1,'user',$2,'hash',$3,'place_prediction',$4,$5,$6,now(),now()+interval '5 minutes','confirmed',$7)`,
    [randomUUID(),randomUUID(),wallet,ix.programId.toBase58(),ix.data.toString('base64'),JSON.stringify(ix.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable}))),signature]);
    const original=fixture.connection.getAccountInfo;
    fixture.connection.getAccountInfo=async(address)=>{
      const account=await original(address);
      if(account&&(typeof address==='string'?address:address.toBase58())===market.chain.market){
        const data=Buffer.from(account.data);data[0]^=1;return {...account,data};
      }
      return account;
    };
    const server=createServer();
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
    const logged:string[]=[],originalError=console.error;
    try{
      const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,prediction]);
      clock.now=market.closeMs+4_000;
      console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
      await expect(reconcileTwitchMarket(database.pool,database.namespace,byte.lifecycle,rows[0] as Parameters<typeof reconcileTwitchMarket>[3],clock.now)).rejects.toThrow('could not be decoded');
      console.error=originalError;
      expect(fixture.state.calls).not.toContain(`POST /api/partner/markets/${pm}/invalidate`);
      expect(logged.map(line=>JSON.parse(line))).toEqual([{event:'byte_account_undecodable',broadcaster:'b1',prediction,pm}]);
      const health=await fetch(`${base}/api/health`).then(response=>response.json()) as {byteAccountAlert:{error:string;checkedAt:string}|null};
      expect(health.byteAccountAlert?.error).toBe('account_undecodable');
      expect(JSON.stringify(health)).not.toContain(prediction);
    }finally{console.error=originalError;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  });
});

// #219: a missing market account falls back to Byte's pools without an alert, and a Twitch cancel advances with the RPC down.
test('a missing Byte account falls back without alert and a Twitch cancel advances while the RPC is down',async()=>{
  test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
  await withDatabase(async database=>{
    await initializeManagedIntents(database.pool);
    const fixture=byteFixture(),clock={now:Date.now()};
    const byte=createByteUsdcProvider({database,key:fixture.key,env:{},fetch:fixture.fetch,now:()=>clock.now,runtime:{
      connection:fixture.connection as unknown as Connection,sponsorPool:database.pool,genesis:DEVNET_GENESIS,sponsor:Keypair.generate(),
      rentFunding:{payer:Keypair.generate(),policy:{maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxAccountsPerUser:0,maxAccountsGlobal:0}},
    }});
    const providers=new MarketProviders(fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet',network:'devnet'}}),[byte]);
    const close=new Date(clock.now+600_000);
    const insert=async(prediction:string)=>{
      await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
        VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Follow up','{"o1":"Sí","o2":"No"}'::jsonb,'byte-usdc-devnet')`,
      [database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
      const pm=await byte.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
      const market=fixture.state.markets.find(entry=>entry.id===pm)!;
      market.closeMs=close.getTime();
      return market;
    };
    const missing=await insert('missing-account');
    const bettor=Keypair.generate(),wallet=bettor.publicKey.toBase58();
    const ix=buildPlaceBetToken({market:missing.chain.market,bettor:wallet,option:0,amount:1_000_000n,nonce:0n,minWeight:0n});
    fixture.state.balances[associatedTokenAddress(wallet)]=1_000_000n;
    const tx=new Transaction({feePayer:bettor.publicKey,...await fixture.connection.getLatestBlockhash()}).add(ix);
    tx.sign(bettor);
    await fixture.connection.sendRawTransaction(tx.serialize());
    fixture.state.accounts.delete(missing.chain.market);
    clock.now+=4_000;
    const server=createServer();
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
    const logged:string[]=[],originalError=console.error,originalGet=fixture.connection.getAccountInfo;
    try{
      console.error=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
      expect(await byte.lifecycle.read('b1','missing-account')).toEqual({phase:'open',pool:1_000_000n,sides:1});
      expect(logged).toEqual([]);
      const health=await fetch(`${base}/api/health`).then(response=>response.json()) as {byteAccountAlert:unknown};
      expect(health.byteAccountAlert).toBeNull();
      console.error=originalError;

      const canceled=await insert('twitch-canceled');
      Object.assign(canceled,{pools:[300_000n,200_000n],total:500_000n});
      await database.query("UPDATE plot_private.plot_twitch_markets SET phase='canceled' WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3",[database.namespace,'b1','twitch-canceled']);
      fixture.connection.getAccountInfo=async()=>{throw new Error('429 Too Many Requests');};
      clock.now+=4_000;
      const {rows}=await database.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction=$2',[database.namespace,'twitch-canceled']);
      expect(clock.now).toBeLessThan(new Date(rows[0].timeout_at).getTime());
      expect(await reconcileTwitchMarket(database.pool,database.namespace,byte.lifecycle,rows[0] as Parameters<typeof reconcileTwitchMarket>[3],clock.now)).toBe('submitted');
      expect(fixture.state.calls).toContain(`POST /api/partner/markets/${canceled.id}/invalidate`);
    }finally{console.error=originalError;fixture.connection.getAccountInfo=originalGet;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  });
});
