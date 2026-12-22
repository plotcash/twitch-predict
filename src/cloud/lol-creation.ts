import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {PublicKey} from '@solana/web3.js';
import type {AccountProfile} from '../identity.js';
import type {ChampionVision} from '../lol/champion-vision.js';
import type {RiotNameVision} from '../lol/riot-name-vision.js';
import {DEFAULT_QUEUES, REMAKE_MAX_SECONDS} from '../lol/next-game.js';
import {OpggLiveGame,OpggLiveUnavailableError} from '../lol/opgg-live.js';
import {Lolpros} from '../lol/lolpros.js';
import {LOL_REGIONS,OpggMcpClient,parseRiotId,type LolMatch} from '../lol/opgg-mcp.js';
import {OpggSummonerSearch,type LolCandidate} from '../lol/opgg-search.js';
import {LOL_TWITCH_GAME,LOL_TWITCH_GAME_ID,TwitchStream,type TwitchStreamInfo} from '../twitch-stream.js';
import type {TwitchLiveFrames} from '../twitch-live-frame.js';
import {Accounts} from './accounts.js';
import {registerMarket,registerOperatorMarket} from './create-market.js';
import {reportMarketCreated,type Analytics} from './analytics.js';
import type {Database} from './database.js';

const accountInput=z.object({riotId:z.string().trim().min(5).max(40),region:z.enum(LOL_REGIONS)});
const settingsInput=z.object({
 accounts:z.array(accountInput).min(1).max(5),
 autoOpen:z.boolean().default(false),
 durationSeconds:z.number().int().min(60).max(1800).default(60),
}).strict();
type Settings=z.infer<typeof settingsInput>;
const MAX_DISCOVERY_ACCOUNTS=8;
const MAX_NAME_CANDIDATES=3;
type Subscription={channel:string;twitch_id:string|null;display_name:string|null;settings:Settings;revision:number;last_opened_at:Date|null;last_closes_at:Date|null;market_ids:string[]};
export type LolCreationSources={live:Pick<OpggLiveGame,'status'>;history:Pick<OpggMcpClient,'recentMatches'>;stream:Pick<TwitchStream,'info'> & Partial<Pick<TwitchStream,'preview'>>;frames?:Pick<TwitchLiveFrames,'capture'>;search?:Pick<OpggSummonerSearch,'accounts'>;pros?:Pick<Lolpros,'accountsForTwitch'>;vision?:Pick<ChampionVision,'check'>;nameReader?:Pick<RiotNameVision,'read'>};
type StreamFrame={stream:TwitchStreamInfo;preview:Awaited<ReturnType<TwitchStream['preview']>>;downloadedAt:number};
type Streamer=AccountProfile & {twitch:NonNullable<AccountProfile['twitch']>};

const accountKey=(account:z.infer<typeof accountInput>)=>`${account.region}:${account.riotId.normalize('NFKC').toLowerCase().replace(/\s+/g,'')}`;
const isRanked=(match:LolMatch)=>DEFAULT_QUEUES.some(queue=>queue===match.gameType)&&match.lengthSeconds>=REMAKE_MAX_SECONDS&&['WIN','LOSE'].includes(match.result);
const fresh=(date:Date,now=Date.now())=>Number.isFinite(date.getTime())&&Math.abs(now-date.getTime())<=60_000;
function twitchProfile(channel:string,stream:TwitchStreamInfo){
 if(stream.login!==channel||!stream.id||!/^\d{1,40}$/.test(stream.id))throw new Error(`No se pudo verificar el perfil de Twitch de @${channel}.`);
 return {id:stream.id,login:channel,displayName:stream.displayName?.trim().slice(0,80)||channel};
}
export function lolMarketWallet(env:NodeJS.ProcessEnv){
 const address=env.PLOT_LOL_MARKET_WALLET||env.PLOT_SOL_RECIPIENT;
 if(!address)return undefined;
 const wallet=new PublicKey(address);
 if(wallet.equals(PublicKey.default))throw new Error('Invalid PLOT_LOL_MARKET_WALLET');
 return wallet.toBase58();
}

const LOG_DEDUPE_MS=30*60_000;
const LOG_SUMMARY_MS=5*60_000;
const MAX_LOG_MESSAGE=300;
export function sanitizeErrorMessage(message:string){
 return message
  .replace(/(?<![A-Za-z0-9])([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi,'$1[redacted]@')
  .replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi,'$1?[redacted]')
  .replace(/(?<![A-Za-z0-9])(Bearer|Basic)\s+[^\s,;]+/gi,'$1 [redacted]')
  .replace(/(?<![A-Za-z0-9])([\w-]*(?:authorization|api[_-]?key|token|key|secret|password))(["']?\s*[=:]\s*)(?:(?:Bearer|Basic)\s+)?["']?[^\s,;&"']+/gi,'$1$2[redacted]')
  .replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g,'[redacted]')
  .slice(0,MAX_LOG_MESSAGE);
}
export function describeError(error:unknown){
 const generic=(name:string)=>!name||name==='Error'||name===name.toLowerCase();
 const type=error instanceof Error?(generic(error.name)?error.constructor?.name||error.name:error.name):typeof error;
 const code=(error as {code?:unknown}|null)?.code;
 return {errorType:type||'Error',...typeof code==='string'&&/^[\w.-]{1,20}$/.test(code)?{code}:{},
  message:sanitizeErrorMessage(error instanceof Error?error.message:String(error))};
}

const upstreamUnavailable=(source:'twitch'|'opgg',error:unknown)=>({status:'upstream_unavailable' as const,source,cause:describeError(error)});

const instructions='Betting applies to the next ranked game that starts after this market closes';

// The streamer's positive achievement is the option viewers can back: winning, more kills and assists, fewer deaths.
const BACKED={win:0,kills:0,assists:0,deaths:1} as const;

export function rankedTemplates(name:string,matches:readonly LolMatch[]){
 const sample=[...new Map(matches.filter(isRanked).map(game=>[game.id,game])).values()]
  .sort((a,b)=>b.endedAt.getTime()-a.endedAt.getTime()).slice(0,10);
 const templates=[{title:`Will ${name} win their next LoL ranked game after close?`,options:['Win','Lose'],backedOption:BACKED.win as 0|1}];
 if(sample.length>=3){
  for(const stat of ['kills','deaths','assists'] as const){
   const average=Math.round(sample.reduce((sum,match)=>sum+match[stat],0)/sample.length*10)/10;
   const line=Math.floor(average)+0.5;
   templates.push({title:`Will ${name} record over ${line} ${stat} in their next ranked game after close?`,options:[`Over ${line}`,`Under ${line}`],backedOption:BACKED[stat]});
  }
 }
 return templates;
}

export class LolCreation {
 private readonly accounts:Accounts;
 private readonly searchSource=new OpggSummonerSearch();
 private readonly pros=new Lolpros();
 private readonly sources:LolCreationSources;
 constructor(private readonly database:Database, sources:Partial<LolCreationSources>={},private readonly vision?:Pick<ChampionVision,'check'>,private readonly operatorWallet?:string,private readonly providerId='solana-devnet',private readonly analytics?:Analytics){
  this.accounts=new Accounts(database);
  this.sources={live:new OpggLiveGame(),history:new OpggMcpClient({clientApp:'plot-lol-cloud/1.0'}),stream:new TwitchStream(),...sources};
 }

 async channels(){
  const {rows}=await this.database.query<{login:string;display_name:string|null}>(`SELECT candidates.login,max(candidates.display_name) AS display_name FROM (
   SELECT twitch.login,twitch.display_name
   FROM plot_private.account_identities twitch
   JOIN plot_private.identity_roles role ON role.namespace=twitch.namespace AND role.account_id=twitch.account_id AND role.is_streamer
   JOIN plot_private.account_identities wallet ON wallet.namespace=twitch.namespace AND wallet.account_id=twitch.account_id AND wallet.provider='wallet'
   WHERE twitch.namespace=$1 AND twitch.provider='twitch' AND twitch.login IS NOT NULL
   UNION ALL
   SELECT channel,display_name FROM plot_private.lol_market_creation WHERE namespace=$1 AND channel NOT LIKE 'disconnected:%'
   ) candidates GROUP BY candidates.login ORDER BY candidates.login`,[this.database.namespace]);
  return rows.map(row=>({login:row.login,displayName:row.display_name??row.login}));
 }

 private async streamer(broadcaster:string):Promise<Streamer|undefined>{
  const {rows}=await this.database.query<{account_id:string}>(`SELECT account_id FROM plot_private.account_identities
   WHERE namespace=$1 AND provider='twitch' AND subject=$2`,[this.database.namespace,broadcaster]);
  if(rows.length!==1)return;
  const profile=await this.accounts.profile(rows[0].account_id);
  if(!profile.isStreamer||!profile.wallet||profile.twitch?.id!==broadcaster)return;
  return {...profile,twitch:profile.twitch};
 }

 async verify(channel:string,input:unknown,options:{includePreview?:boolean;frame?:StreamFrame}={}){
  const {accounts}=z.object({accounts:z.array(accountInput).min(1).max(MAX_DISCOVERY_ACCOUNTS)}).parse(input);
  const stream=options.frame?.stream??await this.sources.stream.info(channel);
  const streamingLol=stream.live&&stream.gameId===LOL_TWITCH_GAME_ID;
  const verifyAccount=async(account:z.infer<typeof accountInput>)=>{
   const result=(state:'not_in_game'|'stale'|'participant_missing'|'stream_not_lol'|'upstream_error'|'different_frame_game'|'verified',champion?:string)=>
    ({...account,state,verified:state==='verified',champion});
   try{
    const status=await this.sources.live.status(parseRiotId(account.riotId),account.region);
    if(!fresh(status.fetchedAt))return result('stale');
    if(!status.inGame)return result('not_in_game');
    const participant=status.game.participants.find(player=>accountKey({
     region:account.region,riotId:`${player.gameName}#${player.tagLine}`,
    })===accountKey(account));
    if(!participant)return result('participant_missing');
    const frame=options.frame;
   if(frame?.preview.ageSeconds!==undefined&&status.game.startedAt.getTime()>frame.downloadedAt-frame.preview.ageSeconds*1000+2000){
    return result('different_frame_game',participant.champion);
   }
   return result(streamingLol?'verified':'stream_not_lol',participant.champion);
   }catch{return result('upstream_error');}
  };
  const checks=[];
  for(let start=0;start<accounts.length;start+=4){
   checks.push(...await Promise.all(accounts.slice(start,start+4).map(verifyAccount)));
  }
  const preview=options.frame?.preview??(options.includePreview!==false&&streamingLol&&stream.previewImageUrl
   ?await this.sources.stream.preview?.(stream.previewImageUrl).catch(()=>undefined):undefined);
  const candidates=checks.filter(account=>account.verified&&account.champion);
  const champions=[...new Set(candidates.flatMap(account=>account.champion?[account.champion]:[]))];
  const vision=this.sources.vision??this.vision;
  const hint=preview&&champions.length?await vision?.check(preview.dataUrl,champions).catch(()=>undefined):undefined;
  const matching=hint?.match&&hint.champion?checks.filter(account=>account.verified&&account.champion===hint.champion?.value):[];
  return {
   stream,accounts:checks,preview,hint,
   matchedAccount:matching.length===1?matching[0]:undefined,
   ambiguous:matching.length>1,
  };
 }

 private async config(channel:string){
  const {rows}=await this.database.query<Subscription>('SELECT * FROM plot_private.lol_market_creation WHERE namespace=$1 AND channel=$2',[this.database.namespace,channel]);
  return rows[0];
 }

 async settings(channel:string){
  const row=await this.config(channel);
  return {settings:row?.settings??null,marketIds:row?.market_ids??[],rules:instructions};
 }

 async discover(channel:string,input:unknown,frame?:StreamFrame){
  const {name,region}=z.object({name:z.string().trim().min(1).max(40),region:z.enum(LOL_REGIONS).optional()}).parse(input);
  const riotId=name.includes('#')?parseRiotId(name):undefined;
  const query=riotId?.gameName??name;
  const search=this.sources.search??this.searchSource;
  const linked=(this.sources.pros??this.pros).accountsForTwitch(channel).catch(()=>undefined);
  const results=[];
  const regions=region?[region]:LOL_REGIONS;
  if(!riotId||!region){
   for(let start=0;start<regions.length;start+=6){
    results.push(...await Promise.all(regions.slice(start,start+6).map(server=>search.accounts(query,server).catch(()=>undefined))));
   }
  }
  const linkedAccounts=await linked;
  const entries=new Map<string,LolCandidate>();
  for(const candidate of [...(linkedAccounts??[]),...results.flatMap(result=>result?.candidates??[])]){
   if(region&&candidate.region!==region)continue;
   if(riotId&&accountKey(candidate)!==accountKey({...candidate,riotId:name}))continue;
   if(!entries.has(accountKey(candidate)))entries.set(accountKey(candidate),candidate);
  }
  const matchesName=(candidate:LolCandidate)=>candidate.riotId.split('#')[0].normalize('NFKC').replace(/\s+/g,'').toLowerCase()
   ===query.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
  const found=riotId&&region?[{riotId:name,region,level:null,source:'opgg' as const}]:[...entries.values()]
   .sort((a,b)=>Number(!!a.lookalike)-Number(!!b.lookalike)||Number(matchesName(b))-Number(matchesName(a)));
  const warning=results.includes(undefined)?'OP.GG no respondió en todas las regiones.':undefined;
  const linkedCount=found.filter(candidate=>candidate.source==='lolpros').length;
  const limit=region?Math.min(MAX_DISCOVERY_ACCOUNTS,Math.max(MAX_NAME_CANDIDATES,linkedCount)):MAX_DISCOVERY_ACCOUNTS;
  const candidates=found.slice(0,limit);
  const verification=candidates.length?await this.verify(channel,{accounts:candidates.map(({riotId,region})=>({riotId,region}))},{frame}):undefined;
  return {candidates,warning,verification};
 }

 async configure(channel:string,input:unknown){
  const settings=settingsInput.parse(input);
  const keys=settings.accounts.map(accountKey);
  if(new Set(keys).size!==keys.length)throw new Error('Duplicate Riot account');
  const before=await this.config(channel);
  const previous=new Set(before?.settings.accounts.map(accountKey));
  const newAccounts=settings.accounts.filter(account=>!previous.has(accountKey(account)));
  const result=newAccounts.length?await this.verify(channel,{accounts:newAccounts},{includePreview:false}):undefined;
  const failed=result?.accounts.find(account=>!account.verified);
  if(failed)throw new Error(`No se pudo verificar ${failed.riotId} en partida mientras el canal transmite LoL.`);
  const profile=twitchProfile(channel,result?.stream??await this.sources.stream.info(channel));
  if(before?.twitch_id&&before.twitch_id!==profile.id)throw new Error('El nombre del canal ahora pertenece a otra cuenta de Twitch.');
  return this.database.transaction(async()=>{
   await this.database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['lol',this.database.namespace,channel])]);
   await this.database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['lol-accounts',this.database.namespace])]);
   const current=await this.config(channel);
   if(current?.revision!==before?.revision)throw new Error('LoL settings changed. Reload and try again');
   const {rows}=await this.database.query<{settings:Settings}>('SELECT settings FROM plot_private.lol_market_creation WHERE namespace=$1 AND channel<>$2',[this.database.namespace,channel]);
   if(rows.some(row=>row.settings.accounts.some(account=>keys.includes(accountKey(account)))))throw new Error('A Riot account already belongs to another streamer');
   await this.database.query(`INSERT INTO plot_private.lol_market_creation(namespace,channel,settings,twitch_id,display_name)
    VALUES($1,$2,$3::jsonb,$4,$5) ON CONFLICT(namespace,channel) DO UPDATE
    SET settings=excluded.settings,twitch_id=excluded.twitch_id,display_name=excluded.display_name,revision=lol_market_creation.revision+1`,
    [this.database.namespace,channel,JSON.stringify(settings),profile.id,profile.displayName]);
   return this.settings(channel);
  });
 }

 async create(channel:string,automatic=false,canRun:()=>Promise<boolean>=async()=>true){
  const subscription=await this.config(channel);
  if(!subscription||automatic&&!subscription.settings.autoOpen)return {status:'disabled'};
  const {settings,last_opened_at:lastOpened,last_closes_at:lastClose}=subscription;
  let stream:TwitchStreamInfo;
  try{stream=await this.sources.stream.info(channel);}
  catch(error){return upstreamUnavailable('twitch',error);}
  if(!stream.live||stream.gameId!==LOL_TWITCH_GAME_ID)return {status:'not_streaming_lol'};
  const profile=twitchProfile(channel,stream);
  if(subscription.twitch_id&&subscription.twitch_id!==profile.id)return {status:'twitch_channel_changed'};
  const accounts=settings.accounts.map(account=>({...account,player:parseRiotId(account.riotId)}));
  const liveResults=await Promise.allSettled(accounts.map(account=>this.sources.live.status(account.player,account.region)));
  const live=liveResults.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
  const liveFailure=liveResults.find((result):result is PromiseRejectedResult=>result.status==='rejected');
  if(liveFailure)return liveFailure.reason instanceof OpggLiveUnavailableError?{status:'match_in_progress_or_unknown'}:upstreamUnavailable('opgg',liveFailure.reason);
  if(live.some(status=>status.inGame||!fresh(status.fetchedAt)))return {status:'match_in_progress_or_unknown'};
  const history=await Promise.allSettled(accounts.map(account=>this.sources.history.recentMatches(account.player,account.region,20)));
  const matches=history.flatMap(result=>result.status==='fulfilled'?result.value:[]);
  if(lastClose&&Date.now()<lastClose.getTime())return {status:'already_created'};
  if(lastClose&&!matches.some(match=>isRanked(match)&&match.startedAt>=lastClose))return {status:'waiting_for_next_ranked'};
  if(live.some(status=>!fresh(status.fetchedAt))||!await canRun())return {status:'observation_expired'};

  const templates=rankedTemplates(profile.displayName.slice(0,45),matches);
  const created:string[]=[];
  const result=await this.database.transaction(async()=>{
   await this.database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['lol',this.database.namespace,channel])]);
   const latest=await this.config(channel);
   if(latest?.revision!==subscription.revision||latest.last_opened_at?.getTime()!==lastOpened?.getTime())return {status:'changed'};
   if(!await canRun())return {status:'observation_expired'};
   const owner=await this.streamer(profile.id);
   const operatorWallet=this.operatorWallet;
   const register=owner
    ?(input:Parameters<typeof registerMarket>[2],opened:number)=>registerMarket(this.database,owner,input,opened,this.providerId,LOL_TWITCH_GAME)
    :operatorWallet
     ?(input:Parameters<typeof registerMarket>[2],opened:number)=>registerOperatorMarket(this.database,profile,operatorWallet,input,opened,this.providerId,LOL_TWITCH_GAME)
     :undefined;
   if(!register)return {status:'operator_wallet_unavailable'};
   if(live.some(status=>!fresh(status.fetchedAt)))return {status:'observation_expired'};
   const group=randomUUID(),opened=Date.now(),knownGames=JSON.stringify([...new Set(matches.map(match=>match.id))]);
   const marketIds=[];
   for(const [index,template] of templates.entries()){
    const input={...template,durationSeconds:settings.durationSeconds,intentId:`lol:${group}:${index}`};
    const prediction=await register(input,opened);
    marketIds.push(prediction);
    const metric=(['win','kills','deaths','assists'] as const)[index];
    const threshold=metric==='win'?null:Number(template.options[0].replace('Over ',''));
    await this.database.query(`INSERT INTO plot_private.lol_market_resolution(namespace,broadcaster,prediction,accounts,opened_at,metric,threshold,known_games)
     VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8::jsonb)`,[this.database.namespace,profile.id,prediction,JSON.stringify(settings.accounts),new Date(opened),metric,threshold,knownGames]);
   }
   await this.database.query('UPDATE plot_private.lol_market_creation SET last_opened_at=$3,market_ids=$4::jsonb,last_closes_at=$5,twitch_id=$6,display_name=$7 WHERE namespace=$1 AND channel=$2',[this.database.namespace,channel,new Date(opened),JSON.stringify(marketIds),new Date(opened+settings.durationSeconds*1000),profile.id,profile.displayName]);
   created.push(...marketIds);
   return {status:'pending_chain',marketIds};
  });
  if(this.analytics)for(const prediction of created)void reportMarketCreated(this.analytics,this.database,profile.id,prediction,'lol');
  return result;
 }

 private readonly logged=new Map<string,{key:string;at:number;suppressed:number;summaryAt:number;writeSummary:(suppressed:number)=>void}>();
 private logOnce(channel:string,key:string,write:()=>void,writeSummary:(suppressed:number)=>void){
  const previous=this.logged.get(channel),now=Date.now();
  if(previous?.key===key&&now-previous.at<LOG_DEDUPE_MS){
   previous.suppressed++;
   if(now-previous.summaryAt<LOG_SUMMARY_MS)return;
   const suppressed=previous.suppressed;
   previous.suppressed=0;previous.summaryAt=now;
   writeSummary(suppressed);
   return;
  }
  if(previous?.suppressed)previous.writeSummary(previous.suppressed);
  this.logged.set(channel,{key,at:now,suppressed:0,summaryAt:now,writeSummary});
  write();
 }
 private clearLog(channel:string){
  const previous=this.logged.get(channel);
  if(previous?.suppressed)previous.writeSummary(previous.suppressed);
  this.logged.delete(channel);
 }

 async tick(canRun:()=>Promise<boolean>){
  const {rows}=await this.database.query<{channel:string}>("SELECT channel FROM plot_private.lol_market_creation WHERE namespace=$1 AND settings->>'autoOpen'='true' AND channel NOT LIKE 'disconnected:%'",[this.database.namespace]);
  for(const {channel} of rows){
   if(!await canRun())return;
   try{
    const result=await this.create(channel,true,canRun);
    if(result.status==='upstream_unavailable'&&'source' in result){
     const {source,cause}=result;
     this.logOnce(channel,`${result.status}:${source}`,
      ()=>console.warn(JSON.stringify({event:'lol_market_creation_upstream_unavailable',channel,source,...cause})),
      suppressed=>console.warn(JSON.stringify({event:'lol_market_creation_upstream_unavailable_summary',channel,source,suppressed})));
    }
    else this.clearLog(channel);
   }catch(error){
    const cause=describeError(error);
    this.logOnce(channel,`${cause.errorType}:${cause.message}`,
     ()=>console.error(JSON.stringify({event:'lol_market_creation_failed',channel,...cause})),
     suppressed=>console.error(JSON.stringify({event:'lol_market_creation_failed_summary',channel,errorType:cause.errorType,suppressed})));
   }
  }
 }
}
