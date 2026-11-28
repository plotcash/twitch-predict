import nacl from 'tweetnacl';
import bs58 from 'bs58';

const storageKey='plotPhantomMobile';
type Pending={state:string;secret:string;publicKey:string;accountId:string|null;expires:number;phase:'connect'|'sign';shared?:string;address?:string;challengeId?:string};
const encode=(value:Uint8Array)=>bs58.encode(value);
const decode=(value:string)=>bs58.decode(value);
const callback=(state:string,phase:'connect'|'sign')=>`${location.origin}/app?phantom_state=${state}&phantom_phase=${phase}#profile`;
const save=(pending:Pending)=>localStorage.setItem(storageKey,JSON.stringify(pending));
const read=():Pending=>{const value=localStorage.getItem(storageKey);if(!value)throw new Error('Volvé a iniciar la conexión desde este navegador.');const pending=JSON.parse(value) as Pending;if(pending.expires<Date.now())throw new Error('La conexión con Phantom venció. Volvé a intentarlo.');return pending;};
export const clearPhantomMobile=()=>localStorage.removeItem(storageKey);
export function startPhantomMobile(accountId:string|null){
 const keys=nacl.box.keyPair(),pending:Pending={state:encode(nacl.randomBytes(24)),secret:encode(keys.secretKey),publicKey:encode(keys.publicKey),accountId,expires:Date.now()+5*60_000,phase:'connect'};save(pending);
 const url=new URL('https://phantom.com/ul/v1/connect');url.search=new URLSearchParams({app_url:location.origin,dapp_encryption_public_key:pending.publicKey,redirect_link:callback(pending.state,'connect')}).toString();location.assign(url.href);
}
function unpack(data:string,nonce:string,shared:Uint8Array){const result=nacl.box.open.after(decode(data),decode(nonce),shared);if(!result)throw new Error('No se pudo verificar la respuesta de Phantom.');return JSON.parse(new TextDecoder().decode(result)) as Record<string,string>;}
async function request<T>(path:string,body:unknown){const token=localStorage.getItem('pointsToken');const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.error||'No se pudo conectar Phantom.');return result as T;}
export async function finishPhantomMobile(params:URLSearchParams):Promise<string> {
 try{
  const pending=read();if(params.get('phantom_state')!==pending.state||params.get('phantom_phase')!==pending.phase)throw new Error('La respuesta no corresponde a esta conexión.');
  if(params.has('errorCode'))throw new Error('Cancelaste la conexión o la firma en Phantom.');
  const token=localStorage.getItem('pointsToken');
  if(pending.accountId){if(!token)throw new Error('La sesión cambió. Volvé a conectar Phantom.');const response=await fetch('/api/points/me',{headers:{Authorization:`Bearer ${token}`}});const account=await response.json();if(!response.ok||account.id!==pending.accountId)throw new Error('La cuenta cambió. Volvé a conectar Phantom.');}else if(token)throw new Error('La cuenta cambió. Volvé a conectar Phantom.');
  const data=params.get('data'),nonce=params.get('nonce');if(!data||!nonce)throw new Error('La respuesta de Phantom está incompleta.');
  if(pending.phase==='connect'){
   const key=params.get('phantom_encryption_public_key');if(!key)throw new Error('La respuesta de Phantom está incompleta.');
   const shared=nacl.box.before(decode(key),decode(pending.secret));const response=unpack(data,nonce,shared);if(!response.public_key||!response.session)throw new Error('La respuesta de Phantom está incompleta.');
   const challenge=await request<{challengeId:string;message:string}>('/api/auth/challenge',{address:response.public_key});
   const next:Pending={...pending,phase:'sign',shared:encode(shared),address:response.public_key,challengeId:challenge.challengeId};save(next);
   const requestNonce=nacl.randomBytes(nacl.box.nonceLength),payload=nacl.box.after(new TextEncoder().encode(JSON.stringify({message:encode(new TextEncoder().encode(challenge.message)),session:response.session,display:'utf8'})),requestNonce,shared);
   const url=new URL('https://phantom.com/ul/v1/signMessage');url.search=new URLSearchParams({dapp_encryption_public_key:pending.publicKey,nonce:encode(requestNonce),payload:encode(payload),redirect_link:callback(pending.state,'sign')}).toString();
   location.assign(url.href);return url.href;
  }
  if(!pending.shared||!pending.challengeId)throw new Error('La conexión con Phantom está incompleta.');const result=unpack(data,nonce,decode(pending.shared));if(!result.signature)throw new Error('Phantom no devolvió una firma.');
  const bytes=decode(result.signature);const signature=btoa(String.fromCharCode(...bytes));const verified=await request<{token:string;account:{id:string}}>('/api/auth/verify',{challengeId:pending.challengeId,signature});if(localStorage.getItem('pointsToken')!==token)throw new Error('La cuenta cambió. Volvé a conectar Phantom.');if(pending.accountId&&verified.account.id!==pending.accountId)throw new Error('Esta wallet ya pertenece a otra cuenta de Plot.');localStorage.setItem('pointsToken',verified.token);clearPhantomMobile();return 'connected';
 }catch(error){clearPhantomMobile();throw error;}
}
