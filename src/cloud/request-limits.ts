/**
 * In-process fixed-window request limits (calendar minute), one counter per name.
 * Never touches the database. Instance error: today there is one plot-api; with N replicas the
 * effective cap is at most N×cap, and a restart opens a new window (at most one extra cap per restart).
 * lol-operator-password stays durable in Database.allowRequest: it guards a shared secret.
 */
export type LimitName='public'|'auth'|'events'|'waitlist'|'bot-auth';
export const LIMITS:Readonly<Record<LimitName,number>>={public:1200,auth:120,events:1200,waitlist:120,'bot-auth':60};
/** retryAfter: whole seconds to the next window, 1..60. */
export type LimitDecision={allowed:true}|{allowed:false;retryAfter:number};
export type RequestLimits={take(name:LimitName):LimitDecision};
export function requestLimits(now:()=>number=Date.now):RequestLimits{
 // Keys are the closed set of names, never user input, so memory stays bounded.
 const counters=new Map<LimitName,{window:number;count:number}>();
 return {take(name){
  const at=now(),window=Math.floor(at/60_000),previous=counters.get(name),count=previous?.window===window?previous.count+1:1;
  counters.set(name,{window,count});
  return count<=LIMITS[name]?{allowed:true}:{allowed:false,retryAfter:Math.max(1,Math.ceil(((window+1)*60_000-at)/1000))};
 }};
}
