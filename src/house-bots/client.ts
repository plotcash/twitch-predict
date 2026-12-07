// A house bot's session with the Plot API (#155): wallet login, one re-login after a 401 and every call as a value.
// The keypair and the token never leave this object.
import {inspect} from 'node:util';
import nacl from 'tweetnacl';
import {z} from 'zod';
import type {Keypair,Transaction} from '@solana/web3.js';
import {BYTE_PROVIDER_ID} from '../markets/byte/program.js';
import type {ManagedInstruction} from '../plot/managed-wallet.js';

export type ApiFailure={kind:'http';status:number;code?:string;message:string}|{kind:'network';message:string};
export type ApiResult<T>={ok:true;value:T}|{ok:false;error:ApiFailure};
export type PlotConfig={id:string;network:string;current?:{id:string}};
export type ManagedIntent={id:string;instruction:ManagedInstruction;expiresAt:string;status:string};
export type IntentState={id:string;status:string;signature:string|null;expiresAt:string};
/** `signature` is null when the server abandoned the intent (then `status` is 'failed'). */
export type Submission={signature:string|null;status:'submitted'|'confirmed'|'failed'};
export type PreparePlaceBet={wallet:string;operation:'place_prediction';parameters:{marketIdentity:string;option:number;amount:string;sequence:'0'}};

const TIMEOUT_MS=15_000;
const MANAGED=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/managed-intents`;
const Instruction=z.object({programId:z.string(),accounts:z.array(z.object({pubkey:z.string(),isSigner:z.boolean(),isWritable:z.boolean()})),data:z.string()});
const Config=z.object({id:z.string(),network:z.string(),current:z.object({id:z.string()}).passthrough().optional()}).passthrough();
const Markets=z.object({markets:z.array(z.unknown())}).passthrough();
const Intent=z.object({id:z.string(),instruction:Instruction,expiresAt:z.string(),status:z.string()}).passthrough();
const State=z.object({id:z.string(),status:z.string(),signature:z.string().nullable(),expiresAt:z.string()}).passthrough();
const Broadcast=z.object({signature:z.string()}).passthrough();
const Submitted=z.object({signature:z.string().nullable(),status:z.enum(['submitted','confirmed','failed'])}).passthrough();
const Challenge=z.object({challengeId:z.string(),message:z.string()}).passthrough();
const Verified=z.object({token:z.string()}).passthrough();

type Request={method:'GET'|'POST';path:string;body?:unknown;key?:string};
const invalid:ApiFailure={kind:'network',message:'Invalid response'};
const errorBody=z.object({error:z.string(),code:z.string().optional()}).passthrough();
const unexpectedChallenge:ApiFailure={kind:'network',message:'unexpected challenge'};
const ISO=String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`;
const escape=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const isIso=(text:string)=>{const time=Date.parse(text);return Number.isFinite(time)&&new Date(time).toISOString()===text;};

/**
 * Only the exact SIWS message the server builds (src/auth.ts) for this wallet and origin, not expired yet:
 * the key never signs free text an API answer chose.
 */
function isLoginMessage(message:string,wallet:string,origin:string,now:number):boolean{
  const match=new RegExp(`^${escape(new URL(origin).host)} wants you to sign in with your Solana account:\n${escape(wallet)}\n\nIniciar sesion en Prediction Mirror\\.\n\n`
    +`URI: ${escape(origin)}\nVersion: 1\nNonce: [0-9a-f]+\nIssued At: (${ISO})\nExpiration Time: (${ISO})$`).exec(message);
  return match!==null&&isIso(match[1])&&isIso(match[2])&&Date.parse(match[2])>now;
}

export class PlotSession{
  readonly wallet:string;
  readonly #api:string;
  readonly #authOrigin:string;
  readonly #now:()=>number;
  readonly #keypair:Keypair;
  readonly #fetch:typeof fetch;
  #token:string|null=null;

  /** `authOrigin`: the URI the server writes in the login message (its AUTH_ORIGIN); by default the origin of `api`. */
  constructor(options:{api:string;authOrigin?:string;keypair:Keypair;fetch?:typeof fetch;now?:()=>number}){
    this.#api=options.api.replace(/\/+$/,'');this.#keypair=options.keypair;this.#fetch=options.fetch??fetch;
    this.#authOrigin=new URL(options.authOrigin??this.#api).origin;this.#now=options.now??Date.now;
    this.wallet=options.keypair.publicKey.toBase58();
  }

  config():Promise<ApiResult<PlotConfig>>{return this.#public({method:'GET',path:'/api/plot/v1/config'},Config);}
  async markets():Promise<ApiResult<unknown[]>>{
    const result=await this.#public({method:'GET',path:'/api/plot/v1/markets'},Markets);
    return result.ok?{ok:true,value:result.value.markets}:result;
  }
  prepare(key:string,body:PreparePlaceBet):Promise<ApiResult<ManagedIntent>>{return this.#authenticated({method:'POST',path:MANAGED,body,key},Intent);}
  reconcile(id:string):Promise<ApiResult<IntentState>>{return this.#authenticated({method:'POST',path:`${MANAGED}/${encodeURIComponent(id)}/reconcile`,body:{}},State);}
  broadcast(id:string,transaction:string):Promise<ApiResult<{signature:string}>>{return this.#authenticated({method:'POST',path:`${MANAGED}/${encodeURIComponent(id)}/broadcast`,body:{transaction}},Broadcast);}
  submit(id:string,signature:string):Promise<ApiResult<Submission>>{return this.#authenticated({method:'POST',path:`${MANAGED}/${encodeURIComponent(id)}/submit`,body:{signature}},Submitted);}
  sign(tx:Transaction):void{tx.sign(this.#keypair);}

  toJSON(){return {wallet:this.wallet};}
  [inspect.custom](){return {wallet:this.wallet};}

  async #public<T>(request:Request,schema:z.ZodType<T>):Promise<ApiResult<T>>{return parse(await this.#send(request,null),schema);}

  async #authenticated<T>(request:Request,schema:z.ZodType<T>):Promise<ApiResult<T>>{
    if(!this.#token){const login=await this.#login();if(!login.ok)return login;}
    let response=await this.#send(request,this.#token);
    if(!response.ok&&response.error.kind==='http'&&response.error.status===401){
      this.#token=null;
      const login=await this.#login();if(!login.ok)return login;
      response=await this.#send(request,this.#token);
    }
    return parse(response,schema);
  }

  async #login():Promise<ApiResult<null>>{
    const challenge=parse(await this.#send({method:'POST',path:'/api/auth/challenge',body:{address:this.wallet}},null),Challenge);
    if(!challenge.ok)return challenge;
    if(!isLoginMessage(challenge.value.message,this.wallet,this.#authOrigin,this.#now()))return {ok:false,error:unexpectedChallenge};
    const signature=Buffer.from(nacl.sign.detached(Buffer.from(challenge.value.message,'utf8'),this.#keypair.secretKey)).toString('base64');
    const verified=parse(await this.#send({method:'POST',path:'/api/auth/verify',body:{challengeId:challenge.value.challengeId,signature}},null),Verified);
    if(!verified.ok)return verified;
    this.#token=verified.value.token;
    return {ok:true,value:null};
  }

  async #send(request:Request,token:string|null):Promise<ApiResult<unknown>>{
    const headers:Record<string,string>={accept:'application/json'};
    if(request.body!==undefined)headers['content-type']='application/json';
    if(token)headers.authorization=`Bearer ${token}`;
    if(request.key)headers['idempotency-key']=request.key;
    let response:Response,text:string;
    try{
      response=await this.#fetch(this.#api+request.path,{method:request.method,headers,body:request.body===undefined?undefined:JSON.stringify(request.body),signal:AbortSignal.timeout(TIMEOUT_MS)});
      text=await response.text();
    }catch(error){return {ok:false,error:{kind:'network',message:error instanceof Error?error.message:'Request failed'}};}
    let body:unknown;
    try{body=JSON.parse(text);}catch{body=undefined;}
    if(response.ok)return body===undefined?{ok:false,error:invalid}:{ok:true,value:body};
    const known=errorBody.safeParse(body);
    return {ok:false,error:known.success
      ?{kind:'http',status:response.status,...(known.data.code===undefined?{}:{code:known.data.code}),message:known.data.error}
      :{kind:'http',status:response.status,message:`HTTP ${response.status}`}};
  }
}

function parse<T>(result:ApiResult<unknown>,schema:z.ZodType<T>):ApiResult<T>{
  if(!result.ok)return result;
  const parsed=schema.safeParse(result.value);
  return parsed.success?{ok:true,value:parsed.data}:{ok:false,error:invalid};
}
