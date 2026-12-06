import type {PlotStartup,StartupRead} from './startup-types.js';

/** Pure: serves each early read once when GET, origin, path+query and Bearer token match; else the network. */
export function createStartupFetch(startup:PlotStartup|undefined,origin:string,network:typeof fetch):typeof fetch{
  const reads:StartupRead[]=[...startup?.reads??[]];
  return (input,init)=>{
    if(reads.length){
      const request=typeof Request!=='undefined'&&input instanceof Request?input:null;
      const raw=typeof input==='string'?input:input instanceof URL?input.href:input.url;
      const method=(init?.method??request?.method??'GET').toUpperCase();
      try{
        const url=new URL(raw,origin);
        const authorization=new Headers(init?.headers??request?.headers).get('authorization');
        const index=method==='GET'&&url.origin===origin?reads.findIndex(read=>read.path===url.pathname+url.search&&authorization===(read.token===null?null:`Bearer ${read.token}`)):-1;
        if(index>=0){
          const [read]=reads.splice(index,1);
          return read.response.catch(()=>network(input,init));
        }
      }catch{/* an unparseable URL goes to the network, which reports it */}
    }
    return network(input,init);
  };
}

let shared:typeof fetch|undefined;
/** The app's fetch for startup reads; resolves `plotStartup` on first use. */
export const startupFetch:typeof fetch=(input,init)=>(shared??=createStartupFetch(globalThis.plotStartup,location.origin,(...args)=>fetch(...args)))(input,init);
export function hasCrossmintSession():boolean{return globalThis.plotStartup?.crossmintSession??false;}
/** The managed-wallet config, or null when Crossmint is off, unreachable or not a client key. */
export async function managedConfig():Promise<{clientApiKey:string}|null>{
  try{
    const response=await startupFetch('/api/managed-wallet/config',{headers:{accept:'application/json'}});
    if(!response.ok)return null;
    const body=await response.json() as {clientApiKey?:unknown}|null;
    return typeof body?.clientApiKey==='string'&&body.clientApiKey.startsWith('ck_')?{clientApiKey:body.clientApiKey}:null;
  }catch{return null;}
}
