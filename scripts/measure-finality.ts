// Measures how long PLOT program signatures take to go from confirmed to finalized on a real RPC (#135). Read-only: no keys, no transactions.
// Usage: npx tsx scripts/measure-finality.ts --rpc <url> [--program <pubkey>] [--samples 20] [--poll-ms 200] [--timeout-ms 120000]
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {Connection,PublicKey} from '@solana/web3.js';

export type FinalityConnection=Pick<Connection,'getSignaturesForAddress'|'getSignatureStatuses'>;
export type FinalityOptions={samples:number;pollMs:number;timeoutMs:number;now?:()=>number;sleep?:(ms:number)=>Promise<void>};
export type FinalityResult={deltas:number[];median:number|null;p95:number|null;max:number|null};

const DEFAULT_PROGRAM='6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C';
const USAGE='Usage: npx tsx scripts/measure-finality.ts --rpc <url> [--program <pubkey>] [--samples 20] [--poll-ms 200] [--timeout-ms 120000]';

/** Nearest-rank percentile over a sorted copy. */
const percentile=(values:number[],p:number)=>{if(!values.length)return null;const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.min(sorted.length,Math.max(1,Math.ceil(p/100*sorted.length)))-1];};

/**
 * Time between seeing each program signature confirmed and seeing it finalized. Signatures first seen already finalized are
 * skipped, and so are those of the first poll: they may have been confirmed long before it, so their delta would be short.
 */
export async function measureFinality(connection:FinalityConnection,program:PublicKey,o:FinalityOptions):Promise<FinalityResult>{
 const now=o.now??(()=>performance.now()),sleep=o.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
 const started=now(),known=new Set<string>(),pending=new Map<string,number>(),deltas:number[]=[];
 let first=true;
 while(deltas.length<o.samples&&now()-started<o.timeoutMs){
  const seenAt=now();
  for(const entry of await connection.getSignaturesForAddress(program,{limit:50},'confirmed')){
   if(known.has(entry.signature))continue;
   known.add(entry.signature);
   if(!first&&entry.confirmationStatus==='confirmed'&&!entry.err)pending.set(entry.signature,seenAt);
  }
  first=false;
  if(pending.size){
   const signatures=[...pending.keys()],{value}=await connection.getSignatureStatuses(signatures);
   const checkedAt=now();
   signatures.forEach((signature,i)=>{
    const status=value[i];
    if(status?.err)pending.delete(signature);
    else if(status?.confirmationStatus==='finalized'&&deltas.length<o.samples){deltas.push(checkedAt-pending.get(signature)!);pending.delete(signature);}
   });
  }
  if(deltas.length<o.samples)await sleep(o.pollMs);
 }
 return {deltas,median:percentile(deltas,50),p95:percentile(deltas,95),max:deltas.length?Math.max(...deltas):null};
}

const ms=(value:number|null)=>value===null?'n/a':`${value.toFixed(0)} ms`;
const positive=(name:string,value:string)=>{if(!/^\d+$/.test(value)||Number(value)<1)throw new Error(`Invalid --${name}: ${value}`);return Number(value);};

/** CLI entry. Without --rpc it prints the usage and sets exitCode 1. */
export async function run(argv:string[],write:(text:string)=>void=text=>void process.stdout.write(text),connect:(rpc:string)=>FinalityConnection=rpc=>new Connection(rpc,'confirmed')):Promise<void>{
 const {values}=parseArgs({args:argv,options:{rpc:{type:'string'},program:{type:'string',default:DEFAULT_PROGRAM},samples:{type:'string',default:'20'},'poll-ms':{type:'string',default:'200'},'timeout-ms':{type:'string',default:'120000'}}});
 if(!values.rpc){write(`${USAGE}\n`);process.exitCode=1;return;}
 const samples=positive('samples',values.samples),result=await measureFinality(connect(values.rpc),new PublicKey(values.program),{samples,pollMs:positive('poll-ms',values['poll-ms']),timeoutMs:positive('timeout-ms',values['timeout-ms'])});
 write(`Measured ${result.deltas.length} of ${samples} program signatures (confirmed -> finalized)\nmedian ${ms(result.median)}\np95 ${ms(result.p95)}\nmax ${ms(result.max)}\n`);
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href)await run(process.argv.slice(2));
