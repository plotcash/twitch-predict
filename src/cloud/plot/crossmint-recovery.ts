import {VersionedMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {crossmintBaseUrl,type CrossmintConfig} from '../../crossmint-session.js';
import type {ManagedIntentProof,ManagedIntentRecovery} from './managed-intents.js';

type ProviderTransaction={id:string;chainType?:string;createdAt:string;status:string;params?:{transaction?:string};onChain?:{txId?:string;txHash?:string}};

/** Older clients saved no provider id. Recover only an exact instruction within its original window. */
export function matchesManagedIntent(transaction:ProviderTransaction,proof:ManagedIntentProof):boolean{
  const created=Date.parse(transaction.createdAt);
  if(transaction.chainType!=='solana'||!Number.isFinite(created)||created<proof.createdAt||created>proof.expiresAt||!transaction.params?.transaction)return false;
  try{
    const bytes=bs58.decode(transaction.params.transaction);
    let message;
    try{message=VersionedTransaction.deserialize(bytes).message;}catch{message=VersionedMessage.deserialize(bytes);}
    // Plot creates messages with static accounts. Lookup-table addresses require on-chain resolution.
    if(message.version!== 'legacy'&&message.addressTableLookups.length)return false;
    const keys=message.getAccountKeys();
    const instructions=message.compiledInstructions.filter(ix=>keys.get(ix.programIdIndex)?.toBase58()===proof.programId);
    if(instructions.length!==1)return false;
    const [instruction]=instructions;
    return Buffer.from(instruction.data).toString('base64')===proof.data&&instruction.accountKeyIndexes.length===proof.accounts.length&&
      Array.from(instruction.accountKeyIndexes).every((index,i)=>keys.get(index)?.toBase58()===proof.accounts[i].pubkey&&message.isAccountSigner(index)===proof.accounts[i].isSigner);
  }catch{return false;}
}

/** How long after its window an operation may still be on its way to the provider's history. */
const ABSENCE_GRACE_MS=10*60_000,CLOCK_SKEW_MS=60_000;
/**
 * With the whole history at hand, proves the wallet created nothing that could be this operation: the user left
 * while the provider asked for a code. Any other live transaction of that time, readable or not, keeps it pending.
 */
function neverCreated(transactions:ProviderTransaction[],proof:ManagedIntentProof,now:number){
  return now>proof.expiresAt+ABSENCE_GRACE_MS&&transactions.every(({status,createdAt})=>{
    const at=Date.parse(createdAt);
    return status==='failed'||status==='cancelled'||at<proof.createdAt-CLOCK_SKEW_MS||at>proof.expiresAt+ABSENCE_GRACE_MS;
  });
}

export function createCrossmintIntentRecovery(config:CrossmintConfig,request:typeof fetch=fetch,now:()=>number=Date.now):ManagedIntentRecovery{
  return async proof=>{
    const all:ProviderTransaction[]=[],matches:ProviderTransaction[]=[];
    const base=`${crossmintBaseUrl(config.environment)}/api/2025-06-09/wallets/${encodeURIComponent(proof.wallet)}/transactions`;
    // Walk the whole history window. Reaching the bound leaves the outcome unknown.
    for(let page=1;page<=10;page++){
      const response=await request(`${base}?page=${page}&perPage=100`,{headers:{'X-API-KEY':config.serverApiKey},signal:AbortSignal.timeout(10_000)});
      if(!response.ok)throw new Error('Could not check the previous wallet transaction.');
      const data=await response.json() as {transactions?:ProviderTransaction[]};
      if(!Array.isArray(data.transactions))throw new Error('Invalid wallet transaction history.');
      all.push(...data.transactions);
      matches.push(...data.transactions.filter(transaction=>matchesManagedIntent(transaction,proof)));
      if(data.transactions.length<100){
        if(!matches.length)return neverCreated(all,proof,now())?{status:'failed'}:null;
        const succeeded=matches.find(transaction=>transaction.status==='success'&&(transaction.onChain?.txId||transaction.onChain?.txHash));
        if(succeeded)return {signature:(succeeded.onChain?.txId??succeeded.onChain?.txHash)!};
        if(matches.every(transaction=>transaction.status==='failed'||transaction.status==='cancelled'))return {status:'failed'};
        return null;
      }
    }
    return null;
  };
}
