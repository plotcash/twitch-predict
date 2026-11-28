import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {Documents} from './documents.js';
import {Points} from '../points.js';

const channelSchema=z.string().regex(/^[a-zA-Z0-9_]{1,40}$/).transform(v=>v.toLowerCase());
const recordSchema=z.record(z.string(),z.unknown());

const pointsDocumentSchema=z.looseObject({
 version:z.literal(1),
 accounts:recordSchema,
 markets:recordSchema,
 bets:z.array(z.unknown()),
 receipts:recordSchema,
 ledger:z.array(z.unknown()),
 channels:z.array(channelSchema),
 sessions:z.record(z.string(),z.string()).default({}),
 streamers:recordSchema.default({}),
});

const waitlistEntrySchema=z.object({
 email:z.string().trim().max(254).email().transform(e=>e.toLowerCase()),
 createdAt:z.string(),
});

const optionalJsonFiles:{file:string;document:string;kind:'object'|'waitlist'}[]=[
 {file:'twitch-bot-auth.json',document:'twitch-bot-auth',kind:'object'},
 {file:'twitch-bot-runtime.json',document:'twitch-bot-runtime',kind:'object'},
 {file:'waitlist.json',document:'waitlist',kind:'waitlist'},
 {file:'byte.json',document:'byte',kind:'object'},
 {file:'byte-twitch.json',document:'byte-twitch',kind:'object'},
];

export interface PlotDevImportSummary {
 dryRun:boolean;
 alreadyImported?:boolean;
 namespace:string;
 accounts:number;
 totalPointsBalance:number;
 sessions:number;
 markets:number;
 bets:number;
 ledger:number;
 receipts:number;
 proposals:number;
 channels:number;
 streamers:number;
 backfilledActivatedStreamers:number;
 optionalDocuments:string[];
 fingerprint:string;
}

async function readOptionalJson(path:string):Promise<unknown|undefined>{
 try{return JSON.parse(await readFile(path,'utf8'));}
 catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}
}

function isAggregateOccupied(name:string,value:unknown):boolean{
 if(Array.isArray(value))return value.length>0;
 if(!value||typeof value!=='object')return false;
 return Object.entries(value as Record<string,unknown>).some(([k,v])=>{
  if(k==='version')return false;
  if(Array.isArray(v))return v.length>0;
  if(v&&typeof v==='object')return Object.keys(v).length>0;
  return Boolean(v);
 });
}

export async function importPlotDevDirectory(options:{
 directory:string;
 apply:boolean;
 databaseUrl?:string;
 directDatabaseUrl?:string;
 namespace?:string;
 env?:NodeJS.ProcessEnv;
}):Promise<PlotDevImportSummary>{
 const namespace=options.namespace??'plot-prod';
 const rawPoints=JSON.parse(await readFile(resolve(options.directory,'points.json'),'utf8'));
 const points=pointsDocumentSchema.parse(rawPoints);

 let totalPointsBalance=0;
 for(const [id,raw] of Object.entries(points.accounts)){
  const account=z.looseObject({
   id:z.string().min(1),
   balance:z.number().int().nonnegative(),
   wallet:z.string().optional(),
  }).parse(raw);
  if(account.id!==id)throw new Error(`Account identity mismatch for ${id}`);
  totalPointsBalance+=account.balance;
 }

 for(const [tokenHash,accountId] of Object.entries(points.sessions)){
  if(!/^[a-f0-9]{64}$/.test(tokenHash))throw new Error('Invalid session hash format');
  if(!points.accounts[accountId])throw new Error(`Session references missing account ${accountId}`);
 }

 let backfilledActivatedStreamers=0;
 const watchedSet=new Set(points.channels);
 for(const [key,raw] of Object.entries(points.streamers)){
  const streamer=z.looseObject({
   channel:channelSchema,
   wallet:z.string(),
   assignedAt:z.string(),
   twitchId:z.string().optional(),
   activated:z.boolean().optional(),
  }).parse(raw);
  if(streamer.activated===undefined&&streamer.twitchId&&watchedSet.has(streamer.channel)){
   streamer.activated=true;
   backfilledActivatedStreamers++;
  }
  points.streamers[key]=streamer;
 }

 const documentsToImport:Record<string,unknown>={points};
 const optionalDocuments:string[]=[];
 for(const spec of optionalJsonFiles){
  const loaded=await readOptionalJson(resolve(options.directory,spec.file));
  if(loaded===undefined)continue;
  if(spec.kind==='waitlist'){
   documentsToImport[spec.document]=z.array(waitlistEntrySchema).parse(loaded);
  }else{
   documentsToImport[spec.document]=z.looseObject({}).parse(loaded);
  }
  optionalDocuments.push(spec.document);
 }

 const fingerprint=createHash('sha256').update(JSON.stringify(documentsToImport)).digest('hex');
 const proposalsRecord=(points as Record<string,unknown>).proposals;
 const proposalsCount=proposalsRecord&&typeof proposalsRecord==='object'?Object.keys(proposalsRecord).length:0;

 const summary:PlotDevImportSummary={
  dryRun:!options.apply,
  namespace,
  accounts:Object.keys(points.accounts).length,
  totalPointsBalance,
  sessions:Object.keys(points.sessions).length,
  markets:Object.keys(points.markets).length,
  bets:points.bets.length,
  ledger:points.ledger.length,
  receipts:Object.keys(points.receipts).length,
  proposals:proposalsCount,
  channels:points.channels.length,
  streamers:Object.keys(points.streamers).length,
  backfilledActivatedStreamers,
  optionalDocuments,
  fingerprint,
 };

 if(!options.apply)return summary;
 if(!options.databaseUrl)throw new Error('DATABASE_URL required when apply=true');

 const docs=new Documents(options.databaseUrl,namespace,{directUrl:options.directDatabaseUrl,env:options.env});
 try{
  await docs.migrate();
  let alreadyImported=false;
  await docs.update('migration',()=>({fingerprint:'',importedAt:''}),async receipt=>{
   if(receipt.fingerprint===fingerprint){alreadyImported=true;return;}
   if(receipt.fingerprint)throw new Error('A different import already exists in namespace '+namespace);
   const heartbeat=await docs.heartbeat();
   if(heartbeat?.active)throw new Error('Stop the cloud worker before importing');
   for(const [docName,docValue] of Object.entries(documentsToImport)){
    if(Array.isArray(docValue)){
     await docs.update(docName,()=>[] as unknown[],current=>{
      if(isAggregateOccupied(docName,current))throw new Error('Target aggregate is not empty: '+docName);
      current.push(...docValue);
     });
    }else{
     await docs.update(docName,()=>({}),current=>{
      if(isAggregateOccupied(docName,current))throw new Error('Target aggregate is not empty: '+docName);
      Object.assign(current,docValue);
     });
    }
   }
   receipt.fingerprint=fingerprint;
   receipt.importedAt=new Date().toISOString();
  });

  // Read-back audit on a clean Points instance to guarantee zero data loss.
  const verifyPoints=new Points('',docs);
  await verifyPoints.load();
  const committed=JSON.parse(verifyPoints.exportStateJson()) as z.infer<typeof pointsDocumentSchema>;
  const committedBalance=Object.values(committed.accounts).reduce<number>((sum,raw)=>sum+(raw as {balance:number}).balance,0);
  if(
   Object.keys(committed.accounts).length!==summary.accounts||
   committedBalance!==summary.totalPointsBalance||
   Object.keys(committed.sessions).length!==summary.sessions||
   Object.keys(committed.markets).length!==summary.markets||
   committed.bets.length!==summary.bets||
   committed.ledger.length!==summary.ledger||
   committed.channels.length!==summary.channels||
   Object.keys(committed.streamers).length!==summary.streamers
  ){
   throw new Error('Post-import verification mismatch');
  }
  return {...summary,alreadyImported};
 }finally{
  await docs.close();
 }
}
