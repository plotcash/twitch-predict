import {Auth} from '../auth.js';
import type {Points} from '../points.js';
import type {Documents} from './documents.js';
import type {MemoVerifier} from '../pollar-memo.js';
/** Auth state and walletLogin commit on one SQL connection, so replay reservation is atomic with account/session creation. */
export class CloudAuth {
 constructor(private points:Points,private documents:Documents,private memoVerifier?:MemoVerifier){}
 private async run<K extends keyof Pick<Auth,'challenge'|'authenticate'|'pollarChallenge'|'pollarAuthenticate'>>(method:K,args:Parameters<Auth[K]>):Promise<Awaited<ReturnType<Auth[K]>>>{
  const {result}=await this.documents.update('auth',():ReturnType<Auth['exportState']>&{flows?:unknown}=>({challenges:{},pollar:{}}),async state=>{
   const auth=new Auth(this.points,undefined,this.memoVerifier);auth.importState(state);
   const fn=auth[method] as (...args:Parameters<Auth[K]>)=>ReturnType<Auth[K]>;
   const result=await fn.apply(auth,args);delete state.flows;Object.assign(state,auth.exportState());return result;
  });return result as Awaited<ReturnType<Auth[K]>>;
 }
 challenge(...a:Parameters<Auth['challenge']>){return this.run('challenge',a);}
 authenticate(...a:Parameters<Auth['authenticate']>){return this.run('authenticate',a);}
 pollarChallenge(...a:Parameters<Auth['pollarChallenge']>){return this.run('pollarChallenge',a);}
 pollarAuthenticate(...a:Parameters<Auth['pollarAuthenticate']>){return this.run('pollarAuthenticate',a);}
}
