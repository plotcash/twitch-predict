import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,SendTransactionError,type AccountInfo,type TransactionInstruction} from '@solana/web3.js';
import {paymentReceiptKey} from '../src/cloud/plot/payment.js';
import {twitchMarketHash,twitchOutcomeHash} from '../src/cloud/plot/identity.js';
import {ResolveRejectedError} from '../src/cloud/plot/twitch.js';
import {SolanaPlotAdapter,creditInstruction,changeMarketInstruction,resolveInstruction,plotAddresses,token2022Ata,TOKEN_2022,verifiedTestConnection,finalizedRpcTransport,type PlotSolanaTransport} from '../src/cloud/plot/solana.js';
import type {Connection} from '@solana/web3.js';
const tag=(name:string)=>createHash('sha256').update(`account:${name}`).digest().subarray(0,8);
const account=(owner:PublicKey,data:Buffer):AccountInfo<Buffer>=>({owner,data,lamports:1,executable:false,rentEpoch:0});
const k=()=>Keypair.generate().publicKey;

test('instructions follow Anchor f6bb39d account order and u64 encoding',()=>{
 const program=k(),authority=k(),mint=k(),owner=k(),treasury=k(),streamer=k(),key='ab'.repeat(32),a=plotAddresses(program);
 const credit=creditInstruction({program,authority,mint,owner,key,amount:'600'});
 assert.equal(credit.data.toString('hex'),'8c2b79f6b050a7b0'+key+'5802000000000000');
 assert.deepEqual(credit.keys.map(x=>x.pubkey.toBase58()),[authority,a.config,mint,owner,token2022Ata(owner,mint),a.mintAuthority,a.payment(key),TOKEN_2022,new PublicKey('11111111111111111111111111111111')].map(x=>x.toBase58()));
 assert.equal(changeMarketInstruction({program,actor:authority,identity:key,operation:'lock_market'}).data.toString('hex'),'6b08b85bdf0db426');
 const resolve=resolveInstruction({program,resolver:authority,identity:key,mint,treasury,streamer,winner:1});assert.equal(resolve.data.toString('hex'),'9b1750ad2e4a17ef01');assert.equal(resolve.keys[6].pubkey.toBase58(),token2022Ata(treasury,mint).toBase58());
 assert.throws(()=>creditInstruction({program,authority,mint,owner,key,amount:'18446744073709551616'}));
});

test('resolve reports the PLOT program rejection code while leaving other send errors unclassified',async()=>{
 const program=k(),mint=k(),payment=k(),resolver=k(),treasury=k(),streamer=k(),identity=twitchMarketHash('b','p'),yes='11'.repeat(32),no='22'.repeat(32),a=plotAddresses(program),accounts=new Map<string,AccountInfo<Buffer>>();
 const config=Buffer.alloc(174);tag('Config').copy(config);config[8]=1;mint.toBuffer().copy(config,41);payment.toBuffer().copy(config,73);resolver.toBuffer().copy(config,105);accounts.set(a.config.toBase58(),account(program,config));
 const market=Buffer.alloc(449);tag('Market').copy(market);a.config.toBuffer().copy(market,8);market[40]=1;Buffer.from(identity,'hex').copy(market,41);Buffer.from(yes,'hex').copy(market,105);Buffer.from(no,'hex').copy(market,137);market[297]=2;
 treasury.toBuffer().copy(market,378);streamer.toBuffer().copy(market,410);market.writeUInt16LE(200,442);market.writeUInt16LE(200,444);market[446]=1;accounts.set(a.market(identity).toBase58(),account(program,market));
 const adapter=(error:unknown)=>new SolanaPlotAdapter({async account(address){return accounts.get(address.toBase58())??null;},async send(){throw new Error('unused');},async sendMany(){throw error;}},{program,mint,paymentAuthority:payment,resolver,binding:async()=>({identity,optionHashes:{yes,no}})});
 const rejection=new SendTransactionError({action:'simulate',signature:'',transactionMessage:'Transaction simulation failed',logs:[`Program ${program.toBase58()} failed: custom program error: 0x1776`]});
 await assert.rejects(adapter(rejection).resolve('b','p','yes'),error=>error instanceof ResolveRejectedError&&error.code==='0x1776');
 const shortSol=new SendTransactionError({action:'send',signature:'',transactionMessage:'Insufficient funds',logs:['Transfer: insufficient lamports 1, need 2039280']});
 await assert.rejects(adapter(shortSol).resolve('b','p','yes'),error=>error===shortSol&&!(error instanceof ResolveRejectedError));
 const tokenFailure=new SendTransactionError({action:'simulate',signature:'',transactionMessage:'Token failed',logs:[`Program ${TOKEN_2022.toBase58()} failed: custom program error: 0x1`]});
 await assert.rejects(adapter(tokenFailure).resolve('b','p','yes'),error=>error===tokenFailure);
 const network=new Error('fetch failed: 503');
 await assert.rejects(adapter(network).resolve('b','p','yes'),error=>error===network);
});

test('reads verified receipt and finalized balances and settlement from program accounts',async()=>{
 const program=k(),mint=k(),payment=k(),resolver=k(),owner=k(),treasury=k(),streamer=k(),identity=twitchMarketHash('b','p'),key='bb'.repeat(32),yes='11'.repeat(32),no='22'.repeat(32),a=plotAddresses(program),marketAddress=a.market(identity),accounts=new Map<string,AccountInfo<Buffer>>();
 const config=Buffer.alloc(174);tag('Config').copy(config);config[8]=1;mint.toBuffer().copy(config,41);payment.toBuffer().copy(config,73);resolver.toBuffer().copy(config,105);accounts.set(a.config.toBase58(),account(program,config));
 const receipt=Buffer.alloc(113);tag('PaymentReceipt').copy(receipt);receipt[8]=1;owner.toBuffer().copy(receipt,9);mint.toBuffer().copy(receipt,41);receipt.writeBigUInt64LE(600n,73);Buffer.from(key,'hex').copy(receipt,81);accounts.set(a.payment(key).toBase58(),account(program,receipt));
 const market=Buffer.alloc(449);tag('Market').copy(market);a.config.toBuffer().copy(market,8);market[40]=1;Buffer.from(identity,'hex').copy(market,41);Buffer.from(yes,'hex').copy(market,105);Buffer.from(no,'hex').copy(market,137);market[297]=2;market.writeBigUInt64LE(600n,314);market.writeBigUInt64LE(400n,322);market.writeBigUInt64LE(1000n,362);market.writeBigUInt64LE(960n,370);market.writeUInt16LE(200,442);market.writeUInt16LE(200,444);treasury.toBuffer().copy(market,378);streamer.toBuffer().copy(market,410);market[446]=2;market[447]=0;accounts.set(marketAddress.toBase58(),account(program,market));
 const position=Buffer.alloc(92);tag('Position').copy(position);position[8]=1;marketAddress.toBuffer().copy(position,9);owner.toBuffer().copy(position,41);position.writeBigUInt64LE(600n,74);accounts.set(a.position(marketAddress,owner).toBase58(),account(program,position));
 const token=Buffer.alloc(165);mint.toBuffer().copy(token);owner.toBuffer().copy(token,32);token.writeBigUInt64LE(100n,64);token[108]=1;accounts.set(token2022Ata(owner,mint).toBase58(),account(TOKEN_2022,token));
 const sendBatches:{authority:string;instructions:TransactionInstruction[]}[]=[];
 const transport:PlotSolanaTransport={async account(address){return accounts.get(address.toBase58())??null;},async send(_ix){return `test-signature`;},async sendMany(ixs,authority){sendBatches.push({authority,instructions:ixs});return `batch-${sendBatches.length}`;}};
 const adapter=new SolanaPlotAdapter(transport,{program,mint,paymentAuthority:payment,resolver,binding:async()=>({identity,optionHashes:{yes,no}})});
 assert.deepEqual(await adapter.findPaymentReceipt(key),{key,wallet:owner.toBase58(),amount:'600',signature:null,finalized:true});
 assert.equal(await adapter.submitCredit({key,wallet:owner.toBase58(),amount:'600'}),'batch-1');
 assert.equal(sendBatches[0].authority,'payment');assert.equal(sendBatches[0].instructions.length,2);
 assert.equal(sendBatches[0].instructions[0].data.toString('hex'),'01');assert.equal(sendBatches[0].instructions[1].data.toString('hex').slice(0,16),'8c2b79f6b050a7b0');
 assert.deepEqual(await adapter.read('b','p'),{phase:'resolved',pool:1000n,sides:2,winner:'yes'});
 market.writeBigUInt64LE(0n,322);assert.equal((await adapter.read('b','p')).sides,1);market.writeBigUInt64LE(400n,322);
 assert.deepEqual(await adapter.marketView('b','p'),{chainStatus:'resolved',options:[{id:'yes',optionIndex:0,stake:'600'},{id:'no',optionIndex:1,stake:'400'}],treasuryBps:200,streamerBps:200,streamerFee:'20',treasuryFee:'20'});
 const result=await adapter.account(owner.toBase58(),[{broadcaster:'b',prediction:'p'}]);assert.equal(result.balance,'100');assert.equal(result.positions[0].payout,'960');assert.equal(result.positions[0].optionIndex,0);assert.equal(result.positions[0].sequence,'0');
 accounts.delete(marketAddress.toBase58());const beforeCreation=await adapter.account(owner.toBase58(),[{broadcaster:'b',prediction:'p'}]);assert.equal(beforeCreation.balance,'100');assert.deepEqual(beforeCreation.positions,[]);accounts.set(marketAddress.toBase58(),account(program,market));
 market.writeUInt16LE(10001,442);await assert.rejects(adapter.marketView('b','p'));market.writeUInt16LE(200,442);
 market[446]=3;assert.equal((await adapter.account(owner.toBase58(),[{broadcaster:'b',prediction:'p'}])).positions[0].payout,'600');
 assert.equal(await adapter.resolve('b','p','yes'),'batch-2');
 const resolveBatch=sendBatches[1];assert.equal(resolveBatch.authority,'resolver');assert.equal(resolveBatch.instructions.length,3);
 const ataProgram=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),systemProgram=new PublicKey('11111111111111111111111111111111');
 for(const [index,owner] of [[0,treasury],[1,streamer]] as [number,PublicKey][]){
  const create=resolveBatch.instructions[index];
  assert.equal(create.programId.toBase58(),ataProgram.toBase58());
  assert.deepEqual(create.data,Buffer.from([1]),'idempotent creation');
  assert.deepEqual(create.keys.map(key=>[key.pubkey.toBase58(),key.isSigner,key.isWritable]),[
   [resolver.toBase58(),true,true],[token2022Ata(owner,mint).toBase58(),false,true],[owner.toBase58(),false,false],
   [mint.toBase58(),false,false],[systemProgram.toBase58(),false,false],[TOKEN_2022.toBase58(),false,false],
  ]);
 }
 const resolve=resolveBatch.instructions[2];assert.equal(resolve.data.toString('hex'),'9b1750ad2e4a17ef00');
 assert.equal(resolve.keys[0].pubkey.toBase58(),resolver.toBase58());
 assert.equal(resolve.keys[6].pubkey.toBase58(),token2022Ata(treasury,mint).toBase58());
 assert.equal(resolve.keys[7].pubkey.toBase58(),token2022Ata(streamer,mint).toBase58());
 receipt[81]=0;await assert.rejects(adapter.findPaymentReceipt(key));
 // A batching transport serves the whole account (token, markets, positions) in one read.
 const batches:number[]=[];let singles=0;
 const batched=new SolanaPlotAdapter({...transport,async account(address){singles++;return accounts.get(address.toBase58())??null;},async accounts(addresses){batches.push(addresses.length);return addresses.map(address=>accounts.get(address.toBase58())??null);}},{program,mint,paymentAuthority:payment,resolver,binding:async()=>({identity,optionHashes:{yes,no}})});
 const viaBatch=await batched.account(owner.toBase58(),[{broadcaster:'b',prediction:'p'},{broadcaster:'b',prediction:'p'}]);
 assert.equal(viaBatch.balance,'100');assert.equal(viaBatch.positions.length,2);assert.equal(viaBatch.positions[0].payout,'600');
 assert.deepEqual(batches,[5]);assert.equal(singles,1,'only the program config is read on its own');
});

test('marketViews reads N markets in one batch and classifies each one',async()=>{
 const program=k(),mint=k(),payment=k(),resolver=k(),yes='11'.repeat(32),no='22'.repeat(32),a=plotAddresses(program),accounts=new Map<string,AccountInfo<Buffer>>();
 const config=Buffer.alloc(174);tag('Config').copy(config);config[8]=1;mint.toBuffer().copy(config,41);payment.toBuffer().copy(config,73);resolver.toBuffer().copy(config,105);accounts.set(a.config.toBase58(),account(program,config));
 const refs=['p1','p2','p3'].map(prediction=>({broadcaster:'b',prediction}));
 const markets=refs.map(({broadcaster,prediction},index)=>{
  const identity=twitchMarketHash(broadcaster,prediction),data=Buffer.alloc(449);tag('Market').copy(data);a.config.toBuffer().copy(data,8);data[40]=1;Buffer.from(identity,'hex').copy(data,41);
  Buffer.from(yes,'hex').copy(data,105);Buffer.from(no,'hex').copy(data,137);data[297]=2;data.writeBigUInt64LE(BigInt(100*(index+1)),314);data.writeBigUInt64LE(50n,322);data.writeUInt16LE(100,442);data.writeUInt16LE(300,444);data[446]=index;
  accounts.set(a.market(identity).toBase58(),account(program,data));return data;
 });
 const batches:string[][]=[];let singles=0,failBatch=false;
 const transport:PlotSolanaTransport={async account(address){singles++;return accounts.get(address.toBase58())??null;},async accounts(addresses){batches.push(addresses.map(address=>address.toBase58()));if(failBatch)throw new Error('429');return addresses.map(address=>accounts.get(address.toBase58())??null);},async send(){return 'unused';}};
 const bindings=new Map<string,()=>Promise<{identity:string;optionHashes:Record<string,string>}>>();
 const adapter=()=>new SolanaPlotAdapter(transport,{program,mint,paymentAuthority:payment,resolver,binding:async(broadcaster,prediction)=>bindings.get(prediction)?.()??{identity:twitchMarketHash(broadcaster,prediction),optionHashes:{yes,no}}});
 const view=(chainStatus:string,first:string)=>({status:'view',view:{chainStatus,options:[{id:'yes',optionIndex:0,stake:first},{id:'no',optionIndex:1,stake:'50'}],treasuryBps:100,streamerBps:300,streamerFee:chainStatus==='canceled'?'0':chainStatus==='resolved'?'0':null,treasuryFee:chainStatus==='canceled'?'0':chainStatus==='resolved'?'0':null}});
 const plot=adapter();
 assert.deepEqual(await plot.marketViews([]),[]);assert.equal(singles,0);assert.equal(batches.length,0);
 assert.deepEqual(await plot.marketViews(refs),[view('open','100'),view('locked','200'),view('resolved','300')]);
 assert.deepEqual(batches,[refs.map(r=>a.market(twitchMarketHash(r.broadcaster,r.prediction)).toBase58())],'one batched read with every market address');
 assert.equal(singles,1,'the config is read on its own, once');
 // The individual view keeps answering what it did before.
 assert.deepEqual(await plot.marketView('b','p1'),view('open','100').view);
 // A missing account is absent; invalid fees invalidate only that market.
 accounts.delete(a.market(twitchMarketHash('b','p2')).toBase58());markets[2].writeUInt16LE(10001,442);
 assert.deepEqual((await plot.marketViews(refs)).map(read=>read.status),['view','absent','invalid']);
 markets[2].writeUInt16LE(100,442);
 // A binding that rejects is a transient database error; one with another identity does not validate.
 bindings.set('p1',async()=>{throw new Error('database down');});bindings.set('p3',async()=>({identity:twitchMarketHash('b','other'),optionHashes:{yes,no}}));
 assert.deepEqual((await plot.marketViews(refs)).map(read=>read.status),['unavailable','absent','invalid']);
 bindings.clear();
 // The batched read failing leaves every market unavailable.
 failBatch=true;assert.deepEqual((await plot.marketViews(refs)).map(read=>read.status),['unavailable','unavailable','unavailable']);failBatch=false;
 // A config read that fails in transport is unavailable; a config that does not match makes every market invalid.
 const configAddress=a.config.toBase58(),configAccount=accounts.get(configAddress)!;
 const down=new SolanaPlotAdapter({...transport,async account(){throw new Error('timeout');}},{program,mint,paymentAuthority:payment,resolver,binding:async(broadcaster,prediction)=>({identity:twitchMarketHash(broadcaster,prediction),optionHashes:{yes,no}})});
 assert.deepEqual((await down.marketViews(refs)).map(read=>read.status),['unavailable','unavailable','unavailable']);
 config[8]=0;assert.deepEqual((await adapter().marketViews(refs)).map(read=>read.status),['invalid','invalid','invalid']);config[8]=1;
 accounts.set(configAddress,account(k(),config));assert.deepEqual((await adapter().marketViews(refs)).map(read=>read.status),['invalid','invalid','invalid']);accounts.set(configAddress,configAccount);
});

test('the feed reads market accounts in confirmed on request; account, receipts, lifecycle and payouts stay finalized',async()=>{
 const program=k(),mint=k(),payment=k(),resolver=k(),owner=k(),identity=twitchMarketHash('b','p'),key='bb'.repeat(32),yes='11'.repeat(32),no='22'.repeat(32),a=plotAddresses(program),marketAddress=a.market(identity),accounts=new Map<string,AccountInfo<Buffer>>();
 const config=Buffer.alloc(174);tag('Config').copy(config);config[8]=1;mint.toBuffer().copy(config,41);payment.toBuffer().copy(config,73);resolver.toBuffer().copy(config,105);accounts.set(a.config.toBase58(),account(program,config));
 const receipt=Buffer.alloc(113);tag('PaymentReceipt').copy(receipt);receipt[8]=1;owner.toBuffer().copy(receipt,9);mint.toBuffer().copy(receipt,41);receipt.writeBigUInt64LE(600n,73);Buffer.from(key,'hex').copy(receipt,81);accounts.set(a.payment(key).toBase58(),account(program,receipt));
 const market=Buffer.alloc(449);tag('Market').copy(market);a.config.toBuffer().copy(market,8);market[40]=1;Buffer.from(identity,'hex').copy(market,41);Buffer.from(yes,'hex').copy(market,105);Buffer.from(no,'hex').copy(market,137);market[297]=2;market.writeBigUInt64LE(600n,314);market.writeBigUInt64LE(400n,322);market.writeBigUInt64LE(1000n,362);market.writeBigUInt64LE(1000n,370);market[446]=2;market[447]=1;accounts.set(marketAddress.toBase58(),account(program,market));
 const position=Buffer.alloc(92);tag('Position').copy(position);position[8]=1;marketAddress.toBuffer().copy(position,9);owner.toBuffer().copy(position,41);position[73]=1;position.writeBigUInt64LE(400n,74);
 const positionAddress=a.position(marketAddress,owner);accounts.set(positionAddress.toBase58(),account(program,position));
 const token=Buffer.alloc(165);mint.toBuffer().copy(token);owner.toBuffer().copy(token,32);token.writeBigUInt64LE(100n,64);token[108]=1;accounts.set(token2022Ata(owner,mint).toBase58(),account(TOKEN_2022,token));
 // A connection that answers from the map and records the commitment of every read.
 const reads:[string,unknown][]=[];
 const connection={
  async getAccountInfo(address:PublicKey,commitment:unknown){reads.push(['getAccountInfo',commitment]);return accounts.get(address.toBase58())??null;},
  async getMultipleAccountsInfo(addresses:PublicKey[],commitment:unknown){reads.push(['getMultipleAccountsInfo',commitment]);return addresses.map(address=>accounts.get(address.toBase58())??null);},
  async getProgramAccounts(_program:PublicKey,o:{commitment:unknown}){reads.push(['getProgramAccounts',o.commitment]);return [{pubkey:positionAddress,account:accounts.get(positionAddress.toBase58())!}];},
 } as unknown as Connection;
 const sent:number[]=[];
 const transport={...finalizedRpcTransport(connection,async()=>'sent'),async sendMany(ixs:unknown[]){sent.push(ixs.length);return 'paid';}};
 const binding=async()=>({identity,optionHashes:{yes,no}});
 const adapter=new SolanaPlotAdapter(transport,{program,mint,paymentAuthority:payment,resolver,binding,markets:async()=>[{broadcaster:'b',prediction:'p',binding:await binding()}]});
 const commitments=()=>{const out=reads.map(([method,commitment])=>`${method}:${String(commitment)}`);reads.length=0;return out;};
 // The transport passes the commitment it is given, and finalized without one.
 await transport.accounts!([marketAddress],'confirmed');await transport.accounts!([marketAddress]);
 assert.deepEqual(commitments(),['getMultipleAccountsInfo:confirmed','getMultipleAccountsInfo:finalized']);
 // A confirmed feed read uses confirmed only for the markets; the config is still checked finalized.
 assert.equal((await adapter.marketViews([{broadcaster:'b',prediction:'p'}],'confirmed'))[0].status,'view');
 assert.deepEqual(commitments(),['getAccountInfo:finalized','getMultipleAccountsInfo:confirmed']);
 await adapter.marketViews([{broadcaster:'b',prediction:'p'}]);
 assert.deepEqual(commitments(),['getMultipleAccountsInfo:finalized'],'finalized by default');
 // Money stays finalized: the account (listed and discovered), the payment receipt, the lifecycle read and the payout.
 assert.equal((await adapter.account(owner.toBase58(),[{broadcaster:'b',prediction:'p'}])).positions[0].payout,'1000');
 assert.equal((await adapter.account(owner.toBase58())).positions.length,1);
 assert.equal((await adapter.findPaymentReceipt(key))?.amount,'600');
 assert.equal((await adapter.read('b','p')).phase,'resolved');
 assert.equal(await adapter.payOut('b','p',{single:false,canRun:async()=>true}),1);assert.deepEqual(sent,[1]);
 const money=commitments();
 assert.ok(money.length>0);
 assert.deepEqual(money.filter(read=>!read.endsWith(':finalized')),[],'no money read leaves finalized');
});

test('network selection rejects remote localnet before connecting',async()=>{
 await assert.rejects(verifiedTestConnection('https://example.com','localnet','fixture'));
 await assert.rejects(verifiedTestConnection('http://127.0.0.1:8899','localnet'));
});

test('PDAs and identity hashes match Anchor f6bb39d published vectors',()=>{
 const program=new PublicKey('8mL78rx2dZufBaBiMnFQG2hCzENKd7euRWurZtp8gEpc'),a=plotAddresses(program);
 const marketHash=twitchMarketHash('channel-123','prediction-456'),paymentHash=paymentReceiptKey('example-provider','test','payment-789');
 assert.equal(marketHash,'6927e138b0220443bd0f9503f759f9fe3250423d7009796d2dfc98ccf3dae4a4');
 assert.equal(twitchOutcomeHash('channel-123','prediction-456','outcome-1'),'6dd45e7b18c7b149a932946229fef86ba782c98c87e31ae27ac23fd046dfd198');
 assert.equal(paymentHash,'1280aa2200c55e307f1bfb790c81441cc8d6397bb73aad9fd39ecc944498758a');
 assert.equal(a.config.toBase58(),'4zuNoPr5GjhnCHKGfPvdz4yEzCaujskpEbtEZiXLHL3X');
 assert.equal(a.market(marketHash).toBase58(),'ENfRt2ry5Eo57v33mdM4H8597ZJ1JPa5chgU4hCSLZDa');
 assert.equal(a.payment(paymentHash).toBase58(),'AMiB8JdEeUYRZQEsJe4LAxrhCYfUsFLjjc9ifXx3uKpb');
});

test('test program override requires the exact finalized upgradeable binary',async()=>{
 const {verifyTestProgramBinary}=await import('../src/cloud/plot/program-verification.js');
 const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),program=k(),dataAddress=k(),binary=Buffer.from('verified-test-binary');
 const programData=Buffer.alloc(45+binary.length);programData.writeUInt32LE(3);binary.copy(programData,45);
 const programAccount=Buffer.alloc(36);programAccount.writeUInt32LE(2);dataAddress.toBuffer().copy(programAccount,4);
 const rpc={async getAccountInfo(address:PublicKey){return address.equals(program)?{...account(loader,programAccount),executable:true}:account(loader,programData);}};
 const expected=createHash('sha256').update(binary).digest('hex');await verifyTestProgramBinary(rpc,program,expected);
 await assert.rejects(verifyTestProgramBinary(rpc,program,'00'.repeat(32)));
});

test('create_market binds the operator, ordered options, timing and streamer to the Anchor instruction',async()=>{
 const {createMarketInstruction}=await import('../src/cloud/plot/solana.js');
 const program=k(),operator=k(),streamer=k(),identity='ab'.repeat(32),options=['11'.repeat(32),'22'.repeat(32)];
 const ix=createMarketInstruction({program,operator,identity,options,close:1800000000,timeout:1800003600,streamer});
 assert.deepEqual(ix.keys.map(x=>[x.pubkey.toBase58(),x.isSigner,x.isWritable]),[[operator.toBase58(),true,true],[plotAddresses(program).config.toBase58(),false,false],[plotAddresses(program).market(identity).toBase58(),false,true],[PublicKey.default.toBase58(),false,false]]);
 assert.equal(ix.data.subarray(0,8).toString('hex'),createHash('sha256').update('global:create_market').digest().subarray(0,8).toString('hex'));
 assert.equal(ix.data.subarray(8,40).toString('hex'),identity);assert.equal(ix.data.readUInt32LE(40),2);
 assert.equal(ix.data.subarray(44,76).toString('hex'),options[0]);assert.equal(ix.data.subarray(76,108).toString('hex'),options[1]);
 assert.equal(ix.data.readBigInt64LE(108),1800000000n);assert.equal(ix.data.readBigInt64LE(116),1800003600n);assert.ok(ix.data.subarray(124).equals(streamer.toBuffer()));
 assert.throws(()=>createMarketInstruction({program,operator,identity,options:[options[0],options[0]],close:1,timeout:2,streamer}));
});

test('a full payout batch fits in one transaction and asks no owner to sign',async()=>{
 const {PAYOUTS_PER_TRANSACTION,settlePositionInstruction}=await import('../src/cloud/plot/solana.js');
 const {Transaction}=await import('@solana/web3.js'),program=k(),mint=k(),resolver=Keypair.generate(),identity='ab'.repeat(32);
 const tx=new Transaction({feePayer:resolver.publicKey,recentBlockhash:k().toBase58()}).add(...Array.from({length:PAYOUTS_PER_TRANSACTION},()=>settlePositionInstruction({program,identity,mint,owner:k()})));
 tx.sign(resolver);assert.ok(tx.serialize().length<=1232);assert.equal(tx.signatures.length,1);
});
