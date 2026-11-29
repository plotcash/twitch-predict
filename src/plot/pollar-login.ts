export const MEMO_PROGRAM_ID='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export type PollarMemoInstruction={programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:Uint8Array|string};
export type PollarMemoClient={solana:{callProgram(params:{instructions:PollarMemoInstruction[]},opts?:{idempotencyKey?:string}):Promise<{status?:string;hash?:string}>}};
export type PollarLoginSession={token:string;account:{id:string;wallet:string;name:string;balance:number}};
type Challenge={nonce:string;memo:string};

/**
 * Signs in a Pollar-managed wallet without Phantom: the server issues a nonce, the
 * wallet signs a Memo transaction holding it, and the server verifies the landed
 * transaction before issuing the same session SIWS would issue.
 */
export async function pollarMemoLogin(input:{client:PollarMemoClient;wallet:string;base?:string;attempts?:number}):Promise<PollarLoginSession>{
  const base=input.base??'',attempts=input.attempts??6;
  const challenge=await post<Challenge>(`${base}/api/auth/pollar/challenge`,{});
  const outcome=await input.client.solana.callProgram({
    instructions:[{programId:MEMO_PROGRAM_ID,accounts:[{pubkey:input.wallet,isSigner:true,isWritable:false}],data:new TextEncoder().encode(challenge.memo)}],
  },{idempotencyKey:`pollar-login-${challenge.nonce}`});
  if(!outcome?.hash)throw new Error('La wallet no devolvió la firma del memo.');
  let lastError='No se pudo verificar el acceso.';
  for(let attempt=0;attempt<attempts;attempt++){
    const response=await fetch(`${base}/api/auth/pollar/verify`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({nonce:challenge.nonce,signature:outcome.hash})});
    if(response.ok)return response.json() as Promise<PollarLoginSession>;
    const body=await response.json().catch(()=>({})) as {error?:string};
    lastError=body.error??lastError;
    if(attempt<attempts-1)await new Promise(resolve=>setTimeout(resolve,2000));
  }
  throw new Error(lastError);
}

async function post<T>(url:string,body:unknown):Promise<T>{
  const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok){const payload=await response.json().catch(()=>({})) as {error?:string};throw new Error(payload.error??'No se pudo iniciar el acceso con Pollar.');}
  return response.json() as Promise<T>;
}
