import {randomBytes,createPublicKey,verify} from 'node:crypto';
import {address,getAddressEncoder} from '@solana/kit';
import type {Points} from './points.js';
import type {MemoVerifier} from './pollar-memo.js';
const id=()=>randomBytes(32).toString('hex');
const ttl=5*60_000;
type Challenge={id:string;address:string;origin:string;message:string;expires:number;preferredToken?:string};
type PollarChallenge={expires:number};
type PersistedAuth={challenges:Record<string,Challenge&{flowId?:string}>;pollar?:Record<string,PollarChallenge>;flows?:unknown};
function publicKey(value:string){const bytes=getAddressEncoder().encode(address(value));return createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(bytes)]),format:'der',type:'spki'});}
export class Auth {
  private challenges=new Map<string,Challenge>();private pollar=new Map<string,PollarChallenge>();
  constructor(readonly points:Points,readonly clock=()=>Date.now(),private readonly memoVerifier?:MemoVerifier){}
  exportState(){return {challenges:Object.fromEntries(this.challenges),pollar:Object.fromEntries(this.pollar)};}
  importState(state:PersistedAuth){
    // Old handoff challenges were bound to the retired flow, not standalone logins.
    this.challenges=new Map(Object.entries(state.challenges).filter(([,challenge])=>!challenge.flowId));
    this.pollar=new Map(Object.entries(state.pollar??{}));
  }
  private prune(){for(const [key,c] of this.challenges)if(c.expires<=this.clock())this.challenges.delete(key);for(const [key,c] of this.pollar)if(c.expires<=this.clock())this.pollar.delete(key);}
  challenge(wallet:string,origin:string,preferredToken?:string){
    this.prune();publicKey(wallet);const url=new URL(origin);if(!['http:','https:'].includes(url.protocol)||url.origin!==origin)throw new Error('Origen inválido');
    if(preferredToken){try{this.points.me(preferredToken);}catch{preferredToken=undefined;}}
    if(this.challenges.size>=1000)throw new Error('Demasiados intentos de acceso');
    const challengeId=id(),nonce=id().slice(0,24),issuedAt=new Date(this.clock()).toISOString(),expires=this.clock()+ttl;
    // SIWS statements use RFC 3986 reserved/unreserved characters (ASCII).
    // Accented text is valid UTF-8 but Phantom rejects it in this grammar.
    // Authentication proves wallet identity; do not force the wallet onto a transaction network.
    const message=`${url.host} wants you to sign in with your Solana account:\n${wallet}\n\nIniciar sesion en Prediction Mirror.\n\nURI: ${origin}\nVersion: 1\nNonce: ${nonce}\nIssued At: ${issuedAt}\nExpiration Time: ${new Date(expires).toISOString()}`;
    this.challenges.set(challengeId,{id:challengeId,address:wallet,origin,message,expires,preferredToken});return {challengeId,message,expiresAt:new Date(expires).toISOString()};
  }
  async authenticate(challengeId:string,signature:string,origin:string){
    const c=this.challenges.get(challengeId);if(!c||c.expires<=this.clock())throw new Error('La firma venció. Volvé a conectar Phantom.');
    if(c.origin!==origin)throw new Error('Origen de firma inválido');
    const bytes=Buffer.from(signature,'base64');if(bytes.length!==64||!verify(null,Buffer.from(c.message),publicKey(c.address),bytes))throw new Error('La firma de Phantom no es válida');
    // Reserve before persistence: two concurrent proofs cannot consume a challenge twice.
    this.challenges.delete(challengeId);
    return this.points.walletLogin(c.address,c.preferredToken);
  }
  pollarChallenge(){
    this.prune();
    if(!this.memoVerifier)throw new Error('El acceso con Pollar no está habilitado.');
    if(this.pollar.size>=1000)throw new Error('Demasiados intentos de acceso');
    const nonce=id().slice(0,24),expires=this.clock()+ttl;this.pollar.set(nonce,{expires});
    return {nonce,memo:`PLOT:${nonce}`,expiresAt:new Date(expires).toISOString()};
  }
  async pollarAuthenticate(nonce:string,signature:string){
    const challenge=this.pollar.get(nonce);
    if(!challenge||challenge.expires<=this.clock())throw new Error('El acceso con Pollar venció. Volvé a intentar.');
    if(!this.memoVerifier)throw new Error('El acceso con Pollar no está habilitado.');
    // Reserve while the RPC read runs, then put it back if the proof is not usable yet:
    // the client may verify before the memo transaction is confirmed and retry.
    this.pollar.delete(nonce);
    try{
      const proof=await this.memoVerifier(signature);
      if(proof.memo!==`PLOT:${nonce}`)throw new Error('El memo no corresponde a este acceso.');
      return await this.points.walletLogin(proof.wallet);
    }catch(e){
      if(challenge.expires>this.clock())this.pollar.set(nonce,challenge);
      throw e;
    }
  }
}
