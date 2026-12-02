import {randomBytes,createPublicKey,verify} from 'node:crypto';
import {address,getAddressEncoder} from '@solana/kit';
import type {IdentityStore} from './identity.js';
import type {CrossmintSessionVerifier} from './crossmint-session.js';
const id=()=>randomBytes(32).toString('hex');
const ttl=5*60_000;
type Challenge={id:string;address:string;origin:string;message:string;expires:number;preferredToken?:string};
type PersistedAuth={challenges:Record<string,Challenge&{flowId?:string}>;pollar?:unknown;flows?:unknown};
function publicKey(value:string){const bytes=getAddressEncoder().encode(address(value));return createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(bytes)]),format:'der',type:'spki'});}
export class Auth {
  private challenges=new Map<string,Challenge>();
  constructor(readonly accounts:IdentityStore,readonly clock=()=>Date.now(),private readonly crossmintVerifier?:CrossmintSessionVerifier){}
  exportState(){return {challenges:Object.fromEntries(this.challenges)};}
  importState(state:PersistedAuth){
    // Old handoff challenges were bound to the retired flow, not standalone logins.
    this.challenges=new Map(Object.entries(state.challenges).filter(([,challenge])=>!challenge.flowId));
  }
  private prune(){for(const [key,c] of this.challenges)if(c.expires<=this.clock())this.challenges.delete(key);}
  async challenge(wallet:string,origin:string,preferredToken?:string){
    this.prune();publicKey(wallet);const url=new URL(origin);if(!['http:','https:'].includes(url.protocol)||url.origin!==origin)throw new Error('Origen inválido');
    if(preferredToken){try{await this.accounts.me(preferredToken);}catch{preferredToken=undefined;}}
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
    return this.accounts.walletLogin(c.address,c.preferredToken);
  }
  /** Crossmint: the JWT proves the user, and the server (not the client) resolves their wallet. */
  async crossmintSession(jwt:string){
    if(!this.crossmintVerifier)throw new Error('El acceso con Crossmint no está habilitado.');
    const proof=await this.crossmintVerifier(jwt);
    return this.accounts.walletLogin(proof.wallet);
  }
}
