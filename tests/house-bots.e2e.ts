// PR demo for #155: the two house bots against the real cloudApp and Byte provider, over the fake Byte and RPC of the tests.
import {expect,test} from '@playwright/test';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import bs58 from 'bs58';
import {Keypair,SendTransactionError,SystemInstruction,SystemProgram,Transaction,type Connection} from '@solana/web3.js';
import {cloudApp} from '../src/cloud/app.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {createByteUsdcProvider} from '../src/markets/byte-provider.js';
import {DEVNET_GENESIS,associatedTokenAddress,decodePlaceBetToken} from '../src/markets/byte/program.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import type {BotRpc} from '../src/house-bots/bet.js';
import {PlotSession} from '../src/house-bots/client.js';
import {Reporter,tick,type HouseBotsDeps,type LogLine} from '../src/house-bots/run.js';
import {byteFixture} from './fixtures/byte-transport.js';
import {testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

test('house bots place opposite bets once through the real API',async()=>{
  test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
  await withDatabase(async database=>{
    // Harness copied from tests/byte-bet-intents.test.ts: the fixture lands Byte instructions, sponsor top-ups are credited here.
    await initializeManagedIntents(database.pool);
    const fixture=byteFixture(),transfers=new Set<string>();
    const connection={
      ...fixture.connection,
      getBlockHeight:async()=>0,
      async sendRawTransaction(raw:Buffer|Uint8Array|number[],options?:unknown){
        const tx=Transaction.from(Buffer.from(raw as Uint8Array));
        if(!tx.instructions.length||!tx.instructions.every(ix=>ix.programId.equals(SystemProgram.programId)))return fixture.connection.sendRawTransaction(raw,options)
          .catch((error:Error)=>{throw new SendTransactionError({action:'simulate',signature:'',transactionMessage:error.message,logs:[]});});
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
    const plot=fixtureProvider({config:{...fixtureProvider().config,id:'solana-devnet',network:'devnet'}});
    const providers=new MarketProviders(plot,[byte]);
    // Without an Origin header the login message names AUTH_ORIGIN, not the local API: HOUSE_BOTS_AUTH_ORIGIN in production terms.
    const authOrigin='https://plot.example';
    const server=cloudApp(database,{AUTH_ORIGIN:authOrigin,DATABASE_URL:'postgres://unused@localhost/test'},providers).listen(0,'127.0.0.1');
    await once(server,'listening');
    const api=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try{
      // A LoL market of a streamer (operator_managed=false, DQ1), created on Byte by the lifecycle, with its stored view.
      const prediction='house-bots-demo',close=new Date(Date.now()+600_000);
      await database.query("INSERT INTO plot_private.games(id,name) VALUES('21779','League of Legends') ON CONFLICT(id) DO NOTHING");
      await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,game_id,operator_managed)
        VALUES($1,'b1',$2,'streamer-wallet','["o1","o2"]',$3,$4,'Who wins?','{"o1":"Win","o2":"Lose"}'::jsonb,'byte-usdc-devnet','21779',false)`,
      [database.namespace,prediction,close,new Date(close.getTime()+3_600_000)]);
      const pm=await byte.lifecycle.create!({broadcaster:'b1',prediction,outcomes:['o1','o2'],close:Math.floor(close.getTime()/1000),timeout:0,wallet:'streamer-wallet'});
      fixture.state.markets.find(entry=>entry.id===pm)!.closeMs=close.getTime();
      await marketViewRefresher(database,providers)();

      // Two funded house bots: 1 USDC and 1 SOL each.
      const keypairs={a:Keypair.generate(),b:Keypair.generate()};
      for(const keypair of Object.values(keypairs)){
        const wallet=keypair.publicKey.toBase58();
        fixture.state.balances[associatedTokenAddress(wallet)]=1_000_000n;
        fixture.state.balances[wallet]=1_000_000_000n;
      }
      const wallets=[keypairs.a.publicKey.toBase58(),keypairs.b.publicKey.toBase58()];
      const run=async(fetchA:typeof fetch=fetch)=>{
        const lines:LogLine[]=[];
        const deps:HouseBotsDeps={sessions:{a:new PlotSession({api,authOrigin,keypair:keypairs.a,fetch:fetchA}),b:new PlotSession({api,authOrigin,keypair:keypairs.b})},rpc:connection as unknown as BotRpc,
          settings:{amount:null,pollMs:15_000,closeMarginMs:20_000,minSolLamports:10_000_000},now:Date.now,log:line=>lines.push(line),sleep:async()=>{}};
        expect(await tick(deps,new Reporter(deps.log))).toBe('ok');
        return lines;
      };
      const intents=async()=>(await database.pool.query<{wallet:string;status:string;program_id:string;instruction:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[]}>(
        'SELECT wallet,status,program_id,instruction,accounts FROM plot_managed_intents WHERE wallet=ANY($1) ORDER BY wallet',[wallets])).rows;

      // Bot a loses its signature: the bet lands, but its submit never reaches the server.
      let lost=false;
      const losing=(async(input:string|URL|Request,init?:RequestInit)=>{
        if(!lost&&String(input).endsWith('/submit')){lost=true;throw new TypeError('fetch failed');}
        return fetch(input,init);
      }) as typeof fetch;
      const first=await run(losing);
      const placed=first.filter(line=>line.event==='house_bot_bet');
      expect(placed.map(line=>`${line.bot}:${line.kind==='failed'?line.reason:line.kind}`).sort(),JSON.stringify(first)).toEqual(['a:api_unavailable','b:placed']);
      expect((await intents()).map(row=>row.status)).toContain('prepared');

      // The next tick finds a's bet account on-chain and records it without signing again.
      const recovered=await run();
      const recorded=recovered.filter(line=>line.event==='house_bot_bet');
      expect(recorded.map(line=>`${line.bot}:${line.kind}`).sort(),JSON.stringify(recovered)).toEqual(['a:already_placed','b:already_placed']);
      expect(recorded.find(line=>line.bot==='a')!.detail).toMatch(/^submit (submitted|confirmed)$/);
      const rows=await intents();
      expect(rows.map(row=>row.wallet).sort()).toEqual([...wallets].sort());
      for(const row of rows)expect(['submitted','confirmed']).toContain(row.status);
      const bets=rows.map(row=>decodePlaceBetToken({programId:row.program_id,accounts:row.accounts,data:row.instruction}));
      expect(new Set(bets.map(bet=>bet.option)).size).toBe(2);
      expect(bets.every(bet=>bet.amount===100_000n&&bet.nonce===0n)).toBe(true);
      expect(bets.map(bet=>bet.bettor).sort()).toEqual([...wallets].sort());

      // A restart: new sessions and a new reporter. Nothing new is prepared.
      const second=await run();
      expect(second.filter(line=>line.event==='house_bot_bet').map(line=>`${line.bot}:${line.kind}`).sort(),JSON.stringify(second)).toEqual(['a:already_placed','b:already_placed']);
      expect((await intents()).length).toBe(2);
    }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  });
});
