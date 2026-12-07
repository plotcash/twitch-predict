import type {Database} from '../cloud/database.js';
import type {MarketProvider,MarketViewRead} from './provider.js';
import type {MarketProviders} from './registry.js';

type Candidate={broadcaster:string;prediction:string;provider_id:string;settled:boolean};
const unavailable:MarketViewRead={status:'unavailable'};

/**
 * The only writer of `plot_market_views`: one batched read per provider and cycle, so no viewer request waits for the chain.
 * A final view is never read again; a settled market that is not final is re-read at most every 60 s. Only what a
 * provider answered is written: a provider that does not answer (timeout, transport, ambiguous) keeps the last view.
 * The provider gets 60 % of the timeout to answer what it could read; a read still in flight after `inFlightMs` no longer
 * blocks its provider. Markets without a view go first, then the oldest view: a provider that reads only part of the
 * batch does not leave the same markets behind every cycle.
 */
export function marketViewRefresher(database:Database,providers:MarketProviders,o:{timeoutMs?:number;inFlightMs?:number}={}){
 const timeoutMs=o.timeoutMs??5000,inFlightMs=o.inFlightMs??60_000,inFlight=new Map<string,Promise<MarketViewRead[]>>(),down=new Set<string>();
 const health=(id:string,answered:boolean)=>{
  if(!answered&&!down.has(id)){down.add(id);console.error(`market-view-worker: ${id} unavailable`);}
  else if(answered&&down.delete(id))console.info(`market-view-worker: ${id} recovered`);
 };
 const refreshProvider=async(id:string,markets:Candidate[],canRun?:()=>Promise<boolean>)=>{
  let provider:MarketProvider;
  try{provider=providers.get(id);}catch{return;} // A retired provider: its markets stay as they are.
  // A hung read is not stacked: the provider is skipped until it settles, or until `inFlightMs` (a read that never ends).
  if(inFlight.has(id))return;
  const refs=markets.map(({broadcaster,prediction})=>({broadcaster,prediction}));
  const read=Promise.resolve().then(()=>provider.marketViews(refs,{timeoutMs:Math.floor(timeoutMs*0.6)})).catch(()=>refs.map(()=>unavailable));
  const release=()=>{clearTimeout(cap);if(inFlight.get(id)===read)inFlight.delete(id);};
  const cap=setTimeout(release,inFlightMs);cap.unref?.();
  inFlight.set(id,read);void read.finally(release);
  let timer:ReturnType<typeof setTimeout>|undefined;
  const results=await Promise.race([read,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})]).finally(()=>clearTimeout(timer));
  if(!results){health(id,false);return;}
  health(id,!markets.every((_,index)=>(results[index]??unavailable).status==='unavailable'));
  if(canRun&&!await canRun())return;
  const broadcasters:string[]=[],predictions:string[]=[],views:(string|null)[]=[],finals:boolean[]=[];
  for(const [index,market] of markets.entries()){
   const result=results[index]??unavailable;
   if(result.status==='unavailable')continue;
   broadcasters.push(market.broadcaster);predictions.push(market.prediction);
   views.push(result.status==='view'?JSON.stringify(result.view):null);
   finals.push(result.status==='view'?['resolved','canceled'].includes(result.view.chainStatus):result.status==='absent'&&market.settled);
  }
  if(!broadcasters.length)return;
  await database.query(`INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,final,observed_at)
   SELECT $1,b,p,v::jsonb,f,now() FROM unnest($2::text[],$3::text[],$4::text[],$5::boolean[]) AS t(b,p,v,f)
   ON CONFLICT (namespace,broadcaster,prediction) DO UPDATE
    SET view=EXCLUDED.view,final=EXCLUDED.final,observed_at=EXCLUDED.observed_at
    WHERE plot_market_views.final IS NOT TRUE`,[database.namespace,broadcasters,predictions,views,finals]);
 };
 return async(canRun?:()=>Promise<boolean>)=>{
  const {rows}=await database.query<Candidate>(`SELECT market.broadcaster,market.prediction,market.provider_id,market.chain_settled_at IS NOT NULL AS settled
   FROM plot_private.plot_twitch_markets market
   LEFT JOIN plot_private.plot_market_views views
    ON views.namespace=market.namespace AND views.broadcaster=market.broadcaster AND views.prediction=market.prediction
   WHERE market.namespace=$1 AND views.final IS NOT TRUE
    AND (market.chain_settled_at IS NULL OR views.observed_at IS NULL OR views.observed_at<now()-interval '60 seconds')
   ORDER BY views.observed_at ASC NULLS FIRST`,[database.namespace]);
  const byProvider=new Map<string,Candidate[]>();
  for(const row of rows){const list=byProvider.get(row.provider_id);if(list)list.push(row);else byProvider.set(row.provider_id,[row]);}
  await Promise.all([...byProvider].map(([id,markets])=>refreshProvider(id,markets,canRun)));
 };
}
