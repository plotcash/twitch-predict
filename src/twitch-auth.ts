import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import type {IdentityStore,TwitchIdentity} from './identity.js';
const nonce=()=>randomBytes(32).toString('hex');
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const equal=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
type OriginSource=string|(()=>string);
type Config={clientId:string;clientSecret:string;origin:OriginSource};
type Flow={accountId?:string;wallet?:string;cookieHash:string;expires:number};
type Pending=Flow&{identity:TwitchIdentity};
export class TwitchAuth {
  private flows=new Map<string,Flow>();private pending=new Map<string,Pending>();
  constructor(readonly accounts:IdentityStore,private readonly config:Config,private readonly request:typeof fetch=fetch,private readonly clock=()=>Date.now()){}
  exportState(){return {flows:Object.fromEntries(this.flows),pending:Object.fromEntries(this.pending)};}
  importState(state:ReturnType<TwitchAuth['exportState']>){this.flows=new Map(Object.entries(state.flows));this.pending=new Map(Object.entries(state.pending));}
  get configured(){return !!this.config.clientId&&!!this.config.clientSecret;}
  /** Resolved per call so a request served on a different host never reuses a stale origin. */
  private get origin(){return typeof this.config.origin==='function'?this.config.origin():this.config.origin;}
  get callbackUrl(){return `${this.origin}/auth/twitch/callback`;}
  private prune(){for(const map of [this.flows,this.pending])for(const [key,f] of map)if(f.expires<=this.clock())map.delete(key);}
  /** Login (no token) creates the session at complete time; linking keeps the existing account. */
  async start(token?:string){
    if(!this.configured)throw new Error('Falta configurar la app de Twitch en el servidor');
    this.prune();if(this.flows.size+this.pending.size>=1000)throw new Error('Too many pending connections');
    let flow:Flow={cookieHash:'',expires:0};
    if(token){const a=await this.accounts.me(token);if(!a.id)throw new Error('Iniciá sesión en Plot antes de vincular Twitch');flow={accountId:a.id,wallet:a.wallet??undefined,cookieHash:'',expires:0};}
    const state=nonce(),cookie=nonce();this.flows.set(state,{...flow,cookieHash:hash(cookie),expires:this.clock()+10*60_000});
    let url:URL;
    try{url=new URL('https://id.twitch.tv/oauth2/authorize');}catch(e){throw new Error('No se pudo armar la URL de Twitch',{cause:e});}
    try{url.search=new URLSearchParams({client_id:this.config.clientId,redirect_uri:this.callbackUrl,response_type:'code',scope:'',state,force_verify:'true'}).toString();}catch(e){throw new Error('No se pudo armar la URL de Twitch',{cause:e});}
    return {url:url.href,cookie};
  }
  consume(state:string,cookie:string,code:string|undefined,denied=false){
    this.prune();const flow=this.flows.get(state);
    if(!flow||!cookie||!equal(flow.cookieHash,hash(cookie)))throw new Error('La conexión venció o se abrió en otro navegador. Volvé a conectar Twitch.');
    this.flows.delete(state);
    if(denied)throw new Error('Cancelaste la conexión con Twitch. Podés volver a intentar.');
    if(!code||code.length>2048)throw new Error('Twitch no devolvió un código de autorización válido');
    return flow;
  }
  async callback(state:string,cookie:string,code:string|undefined,denied=false){return this.exchange(this.consume(state,cookie,code,denied),code!);}
  async exchange(flow:Flow,code:string){
    const response=await this.request('https://id.twitch.tv/oauth2/token',{method:'POST',body:new URLSearchParams({client_id:this.config.clientId,client_secret:this.config.clientSecret,code,grant_type:'authorization_code',redirect_uri:this.callbackUrl}),signal:AbortSignal.timeout(10000)});
    if(!response.ok){
      // Diagnostic: capture Twitch's own reason (no secrets in the payload).
      const detail=await response.clone().text().catch(()=>'');
      let reason=detail.slice(0,120);try{reason=(JSON.parse(detail) as {message?:string}).message??reason;}catch{/* plain-text body: keep the snippet */}
      throw new Error(`Twitch no pudo confirmar el acceso (${response.status}${reason?`: ${reason}`:''}). Volvé a conectar.`);
    }
    const tokens=z.object({access_token:z.string().min(1),token_type:z.string()}).parse(await response.json());
    try{
      const validation=await this.request('https://id.twitch.tv/oauth2/validate',{headers:{Authorization:`OAuth ${tokens.access_token}`},signal:AbortSignal.timeout(10000)});
      if(!validation.ok)throw new Error('Twitch no pudo validar la autorización');
      const validated=z.object({client_id:z.string(),user_id:z.string().regex(/^\d+$/),login:z.string(),expires_in:z.number().positive()}).parse(await validation.json());
      if(validated.client_id!==this.config.clientId)throw new Error('La autorización de Twitch pertenece a otra aplicación');
      const profile=await this.request('https://api.twitch.tv/helix/users',{headers:{Authorization:`Bearer ${tokens.access_token}`,'Client-Id':this.config.clientId},signal:AbortSignal.timeout(10000)});
      if(!profile.ok)throw new Error('No se pudo consultar tu canal de Twitch');
      const parsed=z.object({data:z.array(z.object({id:z.string().regex(/^\d+$/),login:z.string().regex(/^[a-z0-9_]{1,40}$/),display_name:z.string().min(1).max(100)})).length(1)}).parse(await profile.json());
      const user=parsed.data[0];if(user.id!==validated.user_id||user.login!==validated.login)throw new Error('Twitch devolvió una identidad distinta a la autorizada');
      const ticket=nonce();this.pending.set(ticket,{...flow,expires:this.clock()+5*60_000,identity:{id:user.id,login:user.login,displayName:user.display_name,linkedAt:new Date(this.clock()).toISOString()}});return ticket;
    }finally{
      // Identity proof only: no user access/refresh tokens are persisted or sent to the browser.
      try{await this.request('https://id.twitch.tv/oauth2/revoke',{method:'POST',body:new URLSearchParams({client_id:this.config.clientId,token:tokens.access_token}),signal:AbortSignal.timeout(5000)});}catch{/* The short-lived token is discarded even when Twitch revocation is unavailable. */}
    }
  }
  async complete(token:string|undefined,ticket:string,cookie:string){
    this.prune();const p=this.pending.get(ticket);
    // The old combined guard kept one message for expired, replayed or mismatched link completions.
    if(!p||!cookie||!equal(p.cookieHash,hash(cookie)))throw new Error('La cuenta cambió durante la conexión. Volvé a conectar Twitch.');
    // Login flow: the Twitch identity itself opens (or resumes) the Plot account.
    if(!p.accountId){
      this.pending.delete(ticket);
      const resumed=await this.accounts.loginWithTwitch(p.identity);
      return {token:resumed.token,account:resumed.account,created:resumed.created,twitch:p.identity};
    }
    const a=await this.accounts.me(token??'');
    if(a.id!==p.accountId||(p.wallet&&a.wallet!==p.wallet))throw new Error('La cuenta cambió durante la conexión. Volvé a conectar Twitch.');
    this.pending.delete(ticket);return this.accounts.linkTwitch(token!,p.identity);
  }
}
