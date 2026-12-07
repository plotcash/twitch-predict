import type {PlotStartup,StartupRead} from './startup-types.js';

/** Settles with `served`, or rejects with the signal's reason as soon as it aborts, as `fetch` itself would. */
function withAbort(served:Promise<Response>,signal:AbortSignal|null|undefined):Promise<Response>{
  if(!signal)return served;
  return new Promise<Response>((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    served.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

/** Pure: serves each early read once when GET, origin, path+query and Bearer token match; else the network. The caller's abort signal still applies. */
export function createStartupFetch(startup:PlotStartup|undefined,origin:string,network:typeof fetch):typeof fetch{
  const reads:StartupRead[]=[...startup?.reads??[]];
  return (input,init)=>{
    if(reads.length){
      const request=typeof Request!=='undefined'&&input instanceof Request?input:null;
      const raw=typeof input==='string'?input:input instanceof URL?input.href:input.url;
      const method=(init?.method??request?.method??'GET').toUpperCase();
      const signal=init?.signal??request?.signal;
      try{
        const url=new URL(raw,origin);
        const authorization=new Headers(init?.headers??request?.headers).get('authorization');
        // An already aborted call goes to the network, which rejects it, so the one-use read is not spent.
        const index=method==='GET'&&!signal?.aborted&&url.origin===origin?reads.findIndex(read=>read.path===url.pathname+url.search&&authorization===(read.token===null?null:`Bearer ${read.token}`)):-1;
        if(index>=0){
          const [read]=reads.splice(index,1);
          return withAbort(read.response.catch(()=>network(input,init)),signal);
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
