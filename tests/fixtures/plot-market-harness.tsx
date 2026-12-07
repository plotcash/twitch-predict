import {createRoot} from 'react-dom/client';
import {useEffect,useState} from 'react';
import {PlotMarketExperience} from '../../src/ui/plot-market-panel.js';
import type {ManagedWalletClient} from '../../src/plot/managed-wallet.js';
import bs58 from 'bs58';
import {Keypair,VersionedTransaction} from '@solana/web3.js';
import {crossmintWallet,type CrossmintSolanaWallet} from '../../src/plot/crossmint-wallet.js';
const originalFetch=window.fetch.bind(window);window.fetch=(input,init)=>String(input).endsWith('/api/plot/v1/config')?Promise.resolve(Response.json({id:'solana-devnet',network:'devnet',execution:'solana',asset:{id:'PLOT',symbol:'PLOT',decimals:0},program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'})):originalFetch(input,init);
const params=new URLSearchParams(location.search),wallet=params.get('wallet')!;
localStorage.setItem('pointsToken','a'.repeat(64));
localStorage.setItem('plotLoginMethod',params.get('method')??'crossmint');
const status=(params.get('status')??'ready') as 'ready'|'logged-out'|'disabled';
let calls=0;
// `provider=code` acts like a wallet on a new device: before creating the transaction it shows
// its own dialog over the page and waits for the user to request and enter an emailed code.
const askForCode=()=>new Promise<void>(resolve=>{
 const prompt=document.createElement('div');prompt.setAttribute('role','dialog');prompt.setAttribute('aria-label','Confirm it is you');
 prompt.style.cssText='position:fixed;inset:auto 0 0 0;z-index:2147483647;background:#fff;color:#000;padding:16px';
 const send=document.createElement('button');send.textContent='Send code';send.style.cssText='min-height:44px;width:100%';
 send.onclick=()=>{prompt.remove();resolve();};prompt.append('Confirm it is you',send);document.body.append(prompt);
});
const fakeClient:ManagedWalletClient={providerName:'Test wallet',executeInstructions:async(_instructions,{onPrepared})=>{
 if(params.get('provider')==='code')await askForCode();
 await onPrepared?.('provider-tx');
 calls++;(window as unknown as {plotTestCalls:number}).plotTestCalls=calls;
 (window as unknown as {plotTestSignedAt:number}).plotTestSignedAt=performance.now();
 return {hash:'2'.repeat(88)};
},pay:async()=>({})};
// `provider=crossmint-expired` runs the real Crossmint adapter over a fake SDK: the first prepare asks for
// the new-device code and then fails because the blockhash expired meanwhile, as the real SDK does.
const recorded=window as unknown as {plotTestBlockhashes:string[];plotTestPrepared:string[];plotTestApprovals:number};
recorded.plotTestBlockhashes=[];recorded.plotTestPrepared=[];recorded.plotTestApprovals=0;
const fakeSdk:CrossmintSolanaWallet={
 address:wallet,
 sendTransaction:async({serializedTransaction,options})=>{
  if(options.prepareOnly!==true)throw new Error('Expected prepareOnly.');
  recorded.plotTestPrepared.push(VersionedTransaction.deserialize(bs58.decode(serializedTransaction)).message.recentBlockhash);
  if(recorded.plotTestPrepared.length===1){await askForCode();throw new Error('The transaction expired before it could be submitted. Create a new transaction.');}
  return {transactionId:'provider-tx-2'};
 },
 approve:async()=>{recorded.plotTestApprovals++;return {hash:'2'.repeat(88)};},
 transaction:async()=>({status:'success',onChain:{txId:'2'.repeat(88)}}),
};
const client=params.get('provider')==='crossmint-expired'
 ?crossmintWallet(fakeSdk,{blockhash:async()=>{const hash=Keypair.generate().publicKey.toBase58();recorded.plotTestBlockhashes.push(hash);return hash;}})
 :fakeClient;
function MarketHarness(){
 const [updates,setUpdates]=useState(0);
 useEffect(()=>{
  const update=()=>setUpdates(value=>value+1);
  window.addEventListener('plot-test-wallet-update',update);
  return()=>window.removeEventListener('plot-test-wallet-update',update);
 },[]);
 return <PlotMarketExperience wallet={wallet} canBet initialQuery={params.get('channel')??''} managed={status==='ready'?{ready:true,wallet:params.get('managedWallet')??wallet,client:updates?{...client}:client}:{ready:false,client:null,status}}/>;
}
createRoot(document.getElementById('root')!).render(<MarketHarness/>);
