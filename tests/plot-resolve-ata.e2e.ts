import {test,expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,type AccountInfo,type TransactionInstruction} from '@solana/web3.js';
import {SolanaPlotAdapter,plotAddresses,token2022Ata,type PlotSolanaTransport} from '../src/cloud/plot/solana.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {TwitchProjection,reconcileTwitchMarkets} from '../src/cloud/plot/twitch.js';
import {testDatabaseUrl,withDatabase} from './fixtures/database.js';

const tag=(name:string)=>createHash('sha256').update(`account:${name}`).digest().subarray(0,8);
const info=(owner:PublicKey,data:Buffer):AccountInfo<Buffer>=>({owner,data,lamports:1,executable:false,rentEpoch:0});
const ATA_PROGRAM='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

test('the worker resolves and pays a market whose streamer has no PLOT token account',async()=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async database=>{
  const program=Keypair.generate().publicKey,mint=Keypair.generate().publicKey,payment=Keypair.generate().publicKey,resolver=Keypair.generate().publicKey;
  const treasury=Keypair.generate().publicKey,streamer=Keypair.generate().publicKey,a=plotAddresses(program),identity=twitchMarketHash('b','p');
  const yes='11'.repeat(32),no='22'.repeat(32),marketAddress=a.market(identity),store=new Map<string,AccountInfo<Buffer>>();
  const config=Buffer.alloc(174);tag('Config').copy(config);config[8]=1;mint.toBuffer().copy(config,41);payment.toBuffer().copy(config,73);resolver.toBuffer().copy(config,105);
  store.set(a.config.toBase58(),info(program,config));
  const market=Buffer.alloc(449);tag('Market').copy(market);a.config.toBuffer().copy(market,8);market[40]=1;Buffer.from(identity,'hex').copy(market,41);
  Buffer.from(yes,'hex').copy(market,105);Buffer.from(no,'hex').copy(market,137);market[297]=2;
  market.writeBigUInt64LE(600n,314);market.writeBigUInt64LE(400n,322);market.writeBigUInt64LE(1000n,362);market.writeBigUInt64LE(960n,370);
  treasury.toBuffer().copy(market,378);streamer.toBuffer().copy(market,410);market.writeUInt16LE(200,442);market.writeUInt16LE(200,444);market[446]=1;
  store.set(marketAddress.toBase58(),info(program,market));
  // No token accounts exist yet; the simulated program rejects resolve_market until both fee accounts are created.
  const accounts=new Set<string>(),balances=new Map<string,bigint>(),transactions:TransactionInstruction[][]=[];
  const transport:PlotSolanaTransport={
   async account(address){return store.get(address.toBase58())??null;},
   async send(){throw new Error('resolve must create the accounts and resolve atomically');},
   async sendMany(instructions,authority){
    expect(authority).toBe('resolver');transactions.push(instructions);
    for(const ix of instructions){
     if(ix.programId.toBase58()===ATA_PROGRAM){
      expect(ix.data.toString('hex')).toBe('01');
      const destination=token2022Ata(ix.keys[2].pubkey,mint),account=destination.toBase58();
      expect(ix.keys[1].pubkey.equals(destination)).toBe(true);expect(ix.keys[3].pubkey.equals(mint)).toBe(true);
      if(!accounts.has(account)){accounts.add(account);balances.set(account,0n);}
     }else if(ix.programId.equals(program)){
      const treasuryAta=token2022Ata(treasury,mint).toBase58(),streamerAta=token2022Ata(streamer,mint).toBase58();
      if(!accounts.has(treasuryAta)||!accounts.has(streamerAta))throw new Error('AccountNotInitialized');
      expect(ix.data.subarray(0,8).toString('hex')).toBe('9b1750ad2e4a17ef');expect(ix.data[8]).toBe(0);
      balances.set(treasuryAta,balances.get(treasuryAta)!+20n);balances.set(streamerAta,balances.get(streamerAta)!+20n);
      market[446]=2;market[447]=0;
     }else throw new Error('Unexpected program');
    }
    return 'sig-ata-resolve';
   },
   async landed(){return true;},
  };
  const adapter=new SolanaPlotAdapter(transport,{program,mint,paymentAuthority:payment,resolver,binding:async()=>({identity,optionHashes:{yes,no}})});
  const projection=new TwitchProjection(database.pool,database.namespace);
  await projection.register({wallet:'streamer-wallet',twitch:{id:'b'}},{broadcaster:'b',prediction:'p',outcomes:['yes','no'],closesAt:'2020-01-01T00:00:00Z',timeoutAt:'2099-01-02T00:00:00Z'});
  await projection.ingest({id:'lock',broadcaster:'b',prediction:'p',kind:'lock',source:'streamer'});
  await projection.ingest({id:'end',broadcaster:'b',prediction:'p',kind:'resolve',winner:'yes',source:'helix'});
  await reconcileTwitchMarkets(database.pool,database.namespace,adapter);
  await reconcileTwitchMarkets(database.pool,database.namespace,adapter);
  expect(transactions).toHaveLength(1);expect(transactions[0]).toHaveLength(3);
  expect(transactions[0].slice(0,2).map(ix=>ix.keys[1].pubkey.toBase58())).toEqual([token2022Ata(treasury,mint).toBase58(),token2022Ata(streamer,mint).toBase58()]);
  expect(balances.get(token2022Ata(treasury,mint).toBase58())).toBe(20n);
  expect(balances.get(token2022Ata(streamer,mint).toBase58())).toBe(20n);
  const {rows}=await database.query('SELECT phase,winner,chain_settled_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[database.namespace,'b','p']);
  expect(rows[0]).toMatchObject({phase:'resolved',winner:'yes'});
  expect(rows[0].chain_settled_at).not.toBeNull();
 });
});
