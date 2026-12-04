import {createHash,randomUUID} from 'node:crypto';
import type {FactEvents,IntentEvent} from '../analytics/events.js';
import type {Database} from './database.js';

const BATCH=50,MAX_QUEUE=1000,MAX_REMEMBERED=5000,FLUSH_MS=5000,REQUEST_MS=3000;
type Queued={event:string;uuid:string;timestamp:string;properties:Record<string,unknown>};
type FactOptions={
 /** Account id, or omitted when the event belongs to no person. */
 person?:string;
 /** Identifies the operation. PostHog drops a repeat only when uuid, event, person and day match, so pass its stored date too. */
 operation?:string;
 at?:Date;
};

/** The same operation always gets the same event id, whichever process reports it and however many times. */
export function operationUuid(event:string,operation:string){
 const hex=createHash('sha256').update(JSON.stringify(['plot-analytics-v1',event,operation])).digest('hex');
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
}

/**
 * Best-effort sender to PostHog. Callers never wait for it and it never throws: PostgreSQL and the chain stay the
 * source of truth, so a lost event is a gap in a chart and nothing else. Without a key it does nothing.
 * It uses fetch because releases ship bundles only and do not install new runtime packages.
 */
export class Analytics {
 private queue:Queued[]=[];
 private readonly remembered=new Set<string>();
 private timer:ReturnType<typeof setTimeout>|undefined;
 private sending:Promise<void>|undefined;
 constructor(private readonly options:{key?:string;host?:string;common?:Record<string,unknown>;internalAccounts?:readonly string[]}={},private readonly request:typeof fetch=fetch){}
 get enabled(){return !!this.options.key;}

 /** An event the browser reported, for the account the server resolved or for an anonymous tab. */
 intent(event:IntentEvent,properties:Record<string,unknown>,who:{anonymousId:string;account?:{id:string;isStreamer:boolean}}){
  const {anonymousId,account}=who;
  if(account&&event==='signed_in')this.push('$identify',account.id,{$anon_distinct_id:anonymousId,$set:{role:account.isStreamer?'streamer':'viewer'}});
  this.push(event,account?.id??anonymousId,{...properties,source:'web',...(account?{role:account.isStreamer?'streamer':'viewer'}:{$process_person_profile:false})});
 }
 /** An event the server verified. */
 fact<Name extends keyof FactEvents>(event:Name,properties:FactEvents[Name],{person,operation,at}:FactOptions={}){
  const anonymous=!person||person.startsWith('anon-');
  this.push(event,person??'system',{...properties,source:'server',...(anonymous?{$process_person_profile:false}:{})},operation,at);
 }
 private push(event:string,person:string,properties:Record<string,unknown>,operation?:string,at=new Date()){
  if(!this.enabled||this.queue.length>=MAX_QUEUE)return;
  const uuid=operation?operationUuid(event,operation):randomUUID();
  if(operation){
   if(this.remembered.has(uuid))return;
   this.remembered.add(uuid);
   if(this.remembered.size>MAX_REMEMBERED)this.remembered.delete(this.remembered.values().next().value!);
  }
  // $ip is ours, not the viewer's: never let PostHog place people where the server runs.
  this.queue.push({event,uuid,timestamp:at.toISOString(),properties:{...this.options.common,...properties,internal:!!this.options.internalAccounts?.includes(person),distinct_id:person,$geoip_disable:true,$lib:'plot-server'}});
  if(this.queue.length>=BATCH)void this.flush();
  else this.timer??=setTimeout(()=>void this.flush(),FLUSH_MS).unref();
 }
 flush():Promise<void>{
  clearTimeout(this.timer);this.timer=undefined;
  return this.sending??=this.drain().finally(()=>{this.sending=undefined;});
 }
 private async drain(){
  while(this.queue.length){
   const batch=this.queue.splice(0,BATCH);
   if(!await this.send(batch)&&!await this.send(batch)){
    // Forget them, so that a later report of the same operation is sent.
    for(const {uuid} of batch)this.remembered.delete(uuid);
    console.error('Analytics unavailable; events dropped');return;
   }
  }
 }
 /** False only when trying again may help. */
 private async send(batch:Queued[]){
  try{
   const response=await this.request(`${this.options.host??'https://eu.i.posthog.com'}/batch/`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({api_key:this.options.key,batch}),signal:AbortSignal.timeout(REQUEST_MS)});
   await response.body?.cancel();
   if(response.status>=500)return false;
   if(!response.ok)console.error(`Analytics rejected a batch (${response.status})`);
   return true;
  }catch{return false;}
 }
 /** Sends what is left without holding a shutdown for more than `limitMs`. */
 async close(limitMs=REQUEST_MS){
  let timer:ReturnType<typeof setTimeout>|undefined;
  await Promise.race([this.flush().then(()=>this.flush()),new Promise<void>(resolve=>{timer=setTimeout(resolve,limitMs);})]);
  clearTimeout(timer);clearTimeout(this.timer);
 }
}

export function analyticsFromEnv(env:NodeJS.ProcessEnv=process.env,request:typeof fetch=fetch){
 let key=env.POSTHOG_KEY?.trim()||undefined;
 const host=env.POSTHOG_HOST?.trim().replace(/\/+$/,'')||undefined;
 // Only the write-only project key belongs here: a personal key (phx_) can read and change the project.
 // A bad setting turns analytics off; it must never keep the API from starting.
 if(key&&(!key.startsWith('phc_')||host&&!/^(https:\/\/[\w.-]+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/.test(host))){console.error('Invalid POSTHOG_KEY or POSTHOG_HOST; analytics is off');key=undefined;}
 return new Analytics({key,host,common:{environment:env.PLOT_NAMESPACE??'plot-staging',network:env.PLOT_TEST_NETWORK??'devnet'},internalAccounts:(env.POSTHOG_INTERNAL_ACCOUNTS??'').split(',').map(id=>id.trim()).filter(Boolean)},request);
}

type MarketRow={broadcaster:string;prediction:string;broadcaster_login?:string|null};
export const marketFact=(market:MarketRow)=>({market_id:`${market.broadcaster}:${market.prediction}`,...(market.broadcaster_login?{channel:market.broadcaster_login}:{})});

/** Call after the transaction that registered the market commits. Never throws. */
export async function reportMarketCreated(analytics:Analytics,database:Database,broadcaster:string,prediction:string,origin:'streamer'|'lol'){
 if(!analytics.enabled)return;
 try{
  const {rows}=await database.pool.query<MarketRow&{created_at:Date|null}>('SELECT broadcaster,prediction,broadcaster_login,created_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[database.namespace,broadcaster,prediction]);
  if(rows[0])analytics.fact('market_created',{...marketFact(rows[0]),origin},{operation:`${broadcaster}:${prediction}`,at:rows[0].created_at??undefined});
 }catch{/* Analytics never affects a market. */}
}
