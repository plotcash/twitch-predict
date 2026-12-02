import {Buffer} from 'buffer';
import {Connection,clusterApiUrl,SendTransactionError} from '@solana/web3.js';
import {DefinitivePreflightError,type SolPurchaseBroadcast} from './sol-purchase.js';
const genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
/** Never send a signed payment until the RPC proves it is Devnet. */
export function devnetBroadcaster(url=clusterApiUrl('devnet')):SolPurchaseBroadcast {
 const parsed=new URL(url);if(parsed.protocol!=='https:')throw new Error('The Devnet RPC must use HTTPS.');
 const connection=new Connection(url,'confirmed');
 return {async send(bytes){if(await connection.getGenesisHash()!==genesis)throw new Error('El RPC no corresponde a Devnet.');try{return await connection.sendRawTransaction(bytes,{skipPreflight:false,maxRetries:3});}catch(error){if(error instanceof SendTransactionError&&error.message.startsWith('Simulation failed.')&&Array.isArray(error.logs))throw new DefinitivePreflightError('The RPC rejected the simulation; the payment was not sent.');throw error;}},async expiredAbsent(signature,blockhash){if(await connection.getGenesisHash()!==genesis)throw new Error('El RPC no corresponde a Devnet.');const valid=await connection.isBlockhashValid(blockhash,{commitment:'finalized'});if(valid.value)return false;const status=await connection.getSignatureStatuses([signature],{searchTransactionHistory:true});return status.value[0]===null;}};
}

/** Relays order-verified signed SOL payments via same-origin backend RPC without browser CORS failures. */
export function apiSolBroadcaster(
 base:string,
 getToken:()=>Promise<string>,
 fetchImpl:typeof fetch=(input,init)=>fetch(input,init)
):SolPurchaseBroadcast {
 return {
  async send(bytes){
   const token=await getToken();
   const res=await fetchImpl(`${base}/api/plot/v1/sol/broadcast`,{
    method:'POST',
    headers:{'content-type':'application/json',accept:'application/json',authorization:`Bearer ${token}`},
    body:JSON.stringify({transaction:Buffer.from(bytes).toString('base64')}),
   });
   const data=await res.json().catch(()=>({})) as {signature?:string;code?:string;error?:string};
   if(res.status===422&&data.code==='preflight_rejected'){
    throw new DefinitivePreflightError(data.error??'The RPC rejected the simulation; the payment was not sent.');
   }
   if(!res.ok||typeof data.signature!=='string'||!data.signature){
    throw new Error(data.error??'Could not send the payment to Solana Devnet.');
   }
   return data.signature;
  },
  async expiredAbsent(signature,blockhash){
   const token=await getToken();
   const res=await fetchImpl(`${base}/api/plot/v1/sol/expired-absent`,{
    method:'POST',
    headers:{'content-type':'application/json',accept:'application/json',authorization:`Bearer ${token}`},
    body:JSON.stringify({signature,blockhash}),
   });
   const data=await res.json().catch(()=>({})) as {expiredAbsent?:boolean;error?:string};
   if(!res.ok||typeof data.expiredAbsent!=='boolean'){
    throw new Error(data.error??'Could not verify the payment expiry.');
   }
   return data.expiredAbsent;
  },
 };
}
