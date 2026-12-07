import type {AccountProfile} from '../identity.js';
import {sampleProfile} from './sample-types.js';
export const number=(value:number|null|undefined)=>new Intl.NumberFormat('en-US').format(value??0);
export function createAccountClient(base:string,storage:{get():Promise<string|null|undefined>;set(token:string):Promise<void>;clear?():Promise<void>},network:typeof fetch=(input,init)=>fetch(input,init)){
 const request=async<T=unknown>(path:string,body?:unknown,token?:string):Promise<T>=>{
  const response=await network(`${base}${path}`,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  const data=await response.json();if(!response.ok)throw Object.assign(new Error(data.error||`HTTP ${response.status}`),{status:response.status});return data;
 };
 const ensure=async()=>{const token=await storage.get();if(!token)throw Object.assign(new Error('Sign in to continue.'),{status:401});return token;};
 return {request,authRequest:async<T=unknown>(path:string,body?:unknown)=>request<T>(path,body,await ensure()),me:async()=>{const token=await ensure();try{return sampleProfile(await request<AccountProfile>('/api/account/me',undefined,token));}catch(error){
  // A late rejection of an old session must not sign out the one that replaced it.
  if((error as {status?:number}).status===401&&await storage.get()===token)await storage.clear?.();throw error;}}};
}
