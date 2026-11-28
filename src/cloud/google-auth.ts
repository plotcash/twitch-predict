import {GoogleAuth} from '../google-auth.js';
import type {Points} from '../points.js';
import type {Documents} from './documents.js';
type State=ReturnType<GoogleAuth['exportState']>;
/** Consume the callback before the provider exchange; never hold SQL locks while calling Google. */
export class CloudGoogleAuth {
 constructor(private points:Points,private documents:Documents,private config:ConstructorParameters<typeof GoogleAuth>[1],private request:typeof fetch=fetch){}
 get configured(){return !!this.config.clientId;}
 private instance(state:State){const auth=new GoogleAuth(this.points,this.config,this.request);auth.importState(state);return auth;}
 private async update<T>(fn:(auth:GoogleAuth)=>T|Promise<T>){
  const {result}=await this.documents.update('google-auth',():State=>({flows:{},pending:{}}),async state=>{const auth=this.instance(state);const result=await fn(auth);Object.assign(state,auth.exportState());return result;});return result;
 }
 start(token?:string){return this.update(auth=>auth.start(token));}
 async callback(state:string,cookie:string,code:string|undefined,denied=false){
  // Errors after consumption must not roll back consumption (denial/code validation happens after commit).
  const flow=await this.update(auth=>auth.consumeFlow(state,cookie));
  if(denied||!code||code.length>2048)throw new Error('Conexión con Google cancelada o inválida');
  const auth=this.instance({flows:{},pending:{}}),ticket=await auth.exchange(flow,code);
  const pending=auth.exportState().pending[ticket];
  await this.documents.update('google-auth',():State=>({flows:{},pending:{}}),state=>{state.pending[ticket]=pending;});return ticket;
 }
 complete(...args:Parameters<GoogleAuth['complete']>){return this.update(auth=>auth.complete(...args));}
}
