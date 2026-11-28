import {test,expect} from '@playwright/test';
import {Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {sign,createPrivateKey} from 'node:crypto';
import bs58 from 'bs58';
import {prepareSolPayment} from '../src/cloud/plot/sol-payment.js';

test('browser wallet signs purchase, prediction, reload recovery, and claim against isolated fixtures',async({page})=>{
 const payer=Keypair.generate(),wallet=payer.publicKey.toBase58(),recipient=Keypair.generate().publicKey.toBase58(),id='a'.repeat(64),now=Date.now();
 const tx=prepareSolPayment({id,wallet,recipient,lamports:1234,createdAt:now,expiresAt:now+120000},Keypair.generate().publicKey.toBase58());
 const quote={transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),recipient,lamports:'1234',expiresAt:new Date(now+120000).toISOString()};
 let signTx=0,broadcast=0,phase:'open'|'resolved'|'claimed'='open',operation:'place_prediction'|'claim'='place_prediction';
 const sponsor=Keypair.generate(),program=new PublicKey('6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C'),mint=new PublicKey('BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'),identity='e'.repeat(64),blockhash=Keypair.generate().publicKey.toBase58();
 const pda=(...seeds:Buffer[])=>PublicKey.findProgramAddressSync(seeds,program)[0],config=pda(Buffer.from('config')),market=pda(Buffer.from('market'),config.toBuffer(),Buffer.from(identity,'hex')),position=pda(Buffer.from('position'),market.toBuffer(),payer.publicKey.toBuffer()),token=new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),ataProgram=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),ata=PublicKey.findProgramAddressSync([payer.publicKey.toBuffer(),token.toBuffer(),mint.toBuffer()],ataProgram)[0];
 function intentTransaction(kind:'place_prediction'|'claim') {const place=kind==='place_prediction',keys=(place?[payer.publicKey,sponsor.publicKey,config,market,position,mint,ata,token,SystemProgram.programId]:[payer.publicKey,config,market,position,mint,ata,pda(Buffer.from('mint_authority')),token]).map((pubkey,i)=>({pubkey,isSigner:place?i<2:i===0,isWritable:(place?[1,3,4,5,6]:[3,4,5]).includes(i)}));const data=Buffer.alloc(place?25:8);Buffer.from(place?[79,46,195,197,50,91,88,229]:[62,198,214,193,213,159,108,210]).copy(data);if(place)data.writeBigUInt64LE(600n,9);const value=new Transaction({feePayer:sponsor.publicKey,recentBlockhash:blockhash}).add(new TransactionInstruction({programId:program,keys,data}));value.partialSign(sponsor);return value.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');}

 await page.exposeBinding('testSignMessage',(_source,message:number[])=>{const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from(payer.secretKey.slice(0,32))]),format:'der',type:'pkcs8'});return Array.from(sign(null,Buffer.from(message),key));});
 await page.exposeBinding('testSignTransaction',(_source,bytes:number[])=>{signTx++;const signed=Transaction.from(Buffer.from(bytes));signed.partialSign(payer);return Array.from(signed.serialize({requireAllSignatures:false}));});
 await page.addInitScript(({address,publicKey})=>{const account={address,publicKey:new Uint8Array(publicKey),chains:['solana:devnet'],features:['solana:signMessage','solana:signTransaction']};const wallet={version:'1.0.0',name:'Test Wallet',icon:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',chains:['solana:devnet'],accounts:[account],features:{'standard:connect':{version:'1.0.0',connect:async()=>({accounts:[account]})},'solana:signMessage':{version:'1.0.0',signMessage:async({message}:{message:Uint8Array})=>[{signedMessage:message,signature:new Uint8Array(await (window as unknown as {testSignMessage:(message:number[])=>Promise<number[]>}).testSignMessage(Array.from(message)))}]},'solana:signTransaction':{version:'1.0.0',supportedTransactionVersions:['legacy'],signTransaction:async({transaction}:{transaction:Uint8Array})=>[{signedTransaction:new Uint8Array(await (window as unknown as {testSignTransaction:(bytes:number[])=>Promise<number[]>}).testSignTransaction(Array.from(transaction)))}]}}};window.addEventListener('wallet-standard:app-ready',(event:Event)=>(event as CustomEvent<{register:(wallet:unknown)=>void}>).detail.register(wallet));},{address:wallet,publicKey:Array.from(payer.publicKey.toBytes())});
 await page.route('**/api/**',async route=>{const u=new URL(route.request().url()),origin=u.origin;let json:unknown={};
  if(u.pathname==='/api/auth/challenge'){const issued=new Date().toISOString(),expires=new Date(Date.now()+240000).toISOString();json={challengeId:'b'.repeat(64),expiresAt:expires,message:`${u.host} wants you to sign in with your Solana account:\n${wallet}\n\nIniciar sesion en Prediction Mirror.\n\nURI: ${origin}\nVersion: 1\nNonce: ${'c'.repeat(24)}\nIssued At: ${issued}\nExpiration Time: ${expires}`};}
  else if(u.pathname==='/api/auth/verify')json={token:'d'.repeat(64),account:{wallet}};
  else if(u.pathname.endsWith('/packages'))json={network:'devnet',solEnabled:true,packages:[{id:'small',plot:'600',lamports:'1234'},{id:'medium',plot:'400',lamports:'1234'}]};
  else if(u.pathname.endsWith('/account'))json={wallet,balance:phase==='open'?'600':phase==='resolved'?'0':'960',readStatus:'finalized',positions:phase==='open'?[]:[{marketId:'channel:round',optionId:'yes',optionIndex:0,sequence:'1',stake:'600',payout:'960',claimed:phase==='claimed',chainStatus:'resolved'}]};
  else if(u.pathname.endsWith('/markets'))json={markets:[{id:'channel:round',broadcasterId:'channel',predictionId:'round',marketIdentity:identity,title:'¿Gana?',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'600'},{id:'no',label:'No',optionIndex:1,stake:'400'}],twitchStatus:phase==='open'?'open':'resolved',chainStatus:phase==='open'?'open':'resolved',winnerId:phase==='open'?null:'yes',treasuryBps:200,streamerBps:200,streamerFee:'20',treasuryFee:'20',closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'}]};
  else if(u.pathname.endsWith('/intents')){operation=route.request().postDataJSON().operation;json={id:'intent',transaction:intentTransaction(operation),lastValidBlockHeight:42,status:'prepared'};}
  else if(u.pathname.endsWith('/intents/intent/reconcile')){phase=operation==='place_prediction'?'resolved':'claimed';json={status:'confirmed'};}
  else if(u.pathname.endsWith('/intents/intent/submit'))json={status:'submitted'};
  else if(u.pathname.endsWith('/orders'))json={id,wallet,amount:'600'};
  else if(u.pathname.endsWith('/prepare'))json=quote;
  else if(u.pathname.endsWith('/sol/broadcast')){broadcast++;const raw=route.request().postDataJSON().transaction;json={signature:bs58.encode(Transaction.from(Buffer.from(raw,'base64')).signature!)};}
  else if(u.pathname.endsWith('/payment'))json={wallet,amount:'600',finalized:true};
  await route.fulfill({json});
 });

 await page.goto('/plot-markets.html');
 await page.getByRole('button',{name:'Iniciar sesión con wallet'}).click();
 await expect(page.getByText('Saldo: 600 PLOT')).toBeVisible();
 await page.getByRole('button',{name:/Elegir 600 PLOT/}).click();
 await expect(page.getByText(/0.000001234 SOL/)).toBeVisible();
 await page.getByRole('button',{name:'Firmar y enviar pago'}).click();
 await page.getByRole('button',{name:'Revisar pago y crédito'}).click();
 await expect(page.getByRole('button',{name:/Elegir 600 PLOT/})).toBeVisible();
 expect(signTx).toBe(1);
 expect(broadcast).toBe(1);

 await page.locator('.phone-market').getByRole('button',{name:/Sí/}).click();
 await expect(page.getByText('Cobro total estimado')).toBeVisible();
 await page.getByRole('button',{name:'Preparar predicción'}).click();

 // Reloading before signing preserves the pending intent when logging back in.
 await page.reload();
 await page.getByRole('button',{name:'Iniciar sesión con wallet'}).click();
 await expect(page.getByText('Operación pendiente')).toBeVisible();
 await page.getByRole('button',{name:'Firmar predicción o cobro'}).click();
 await page.getByRole('button',{name:'Revisar operación'}).click();

 await expect(page.getByText('Ganancia neta personal')).toBeVisible();
 await expect(page.getByText('Cobro total: 960 PLOT · Neto: 360 PLOT')).toBeVisible();
 await expect(page.getByText('20 PLOT / 20 PLOT')).toBeVisible();

 await page.getByRole('button',{name:'Preparar cobro'}).click();
 await page.getByRole('button',{name:'Firmar predicción o cobro'}).click();
 await page.getByRole('button',{name:'Revisar operación'}).click();
 await expect(page.getByText('Saldo: 960 PLOT')).toBeVisible();
 expect(signTx).toBe(3);
});
