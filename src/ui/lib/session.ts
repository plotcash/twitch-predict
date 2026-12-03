/** The Plot session of this browser and the one way to call our API with it. */
export const sessionToken=()=>localStorage.getItem('pointsToken')??'';
export const browserStore={getItem:async(k:string)=>localStorage.getItem(k),setItem:async(k:string,v:string)=>localStorage.setItem(k,v),deleteItem:async(k:string)=>localStorage.removeItem(k)};

/** GET without a body, POST with one. Errors carry the server's text and its HTTP `status`. */
export async function apiRequest<T=unknown>(path:string,body?:unknown,{timeoutMs=15000,fallback='Could not complete the operation.'}:{timeoutMs?:number;fallback?:string}={}):Promise<T>{
 const token=sessionToken();
 const response=await fetch(path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
 const data=await response.json().catch(()=>null) as {error?:unknown}|null;
 if(!response.ok||data===null)throw Object.assign(new Error(typeof data?.error==='string'?data.error:fallback),{status:response.status});
 return data as T;
}
