import {Auth} from '../auth.js';
import type {Points} from '../points.js';
import type {Documents} from './documents.js';
import type {CrossmintSessionVerifier} from '../crossmint-session.js';
/** Auth state and walletLogin commit on one SQL connection, so replay reservation is atomic with account/session creation. */
export class CloudAuth {
 constructor(private points:Points,private documents:Documents,private crossmintVerifier?:CrossmintSessionVerifier){}
 private async run<K extends keyof Pick<Auth,'challenge'|'authenticate'|'crossmintSession'>>(method:K,args:Parameters<Auth[K]>):Promise<Awaited<ReturnType<Auth[K]>>>{
  const {result}=await this.documents.update('auth',():ReturnType<Auth['exportState']>&{flows?:unknown}=>({challenges:{}}),async state=>{
   const auth=new Auth(this.points,undefined,this.crossmintVerifier);auth.importState(state);
   const fn=auth[method] as (...args:Parameters<Auth[K]>)=>ReturnType<Auth[K]>;
   const result=await fn.apply(auth,args);delete state.flows;delete (state as {pollar?:unknown}).pollar;Object.assign(state,auth.exportState());return result;
  });return result as Awaited<ReturnType<Auth[K]>>;
 }
 challenge(...a:Parameters<Auth['challenge']>){return this.run('challenge',a);}
 authenticate(...a:Parameters<Auth['authenticate']>){return this.run('authenticate',a);}
 crossmintSession(...a:Parameters<Auth['crossmintSession']>){return this.run('crossmintSession',a);}
}
