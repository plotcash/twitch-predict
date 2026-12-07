// Measures GET /api/plot/v1/account against a local PostgreSQL and an in-memory PLOT chain with simulated RPC latency (#132).
// Usage: bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30 [--out file.md]
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {Keypair} from '@solana/web3.js';
import {Accounts} from '../src/cloud/accounts.js';
import {cloudApp} from '../src/cloud/app.js';
import {Database} from '../src/cloud/database.js';
import {twitchMarketHash,twitchOutcomeHash} from '../src/cloud/plot/identity.js';
import {SolanaPlotAdapter} from '../src/cloud/plot/solana.js';
import {fixtureProvider} from '../tests/fixtures/provider.js';
import {withServer} from '../tests/fixtures/http.js';
import {plotChain,seedPlotMarkets} from '../tests/fixtures/plot-chain.js';

export type MeasureOptions={markets:number[];positions:number;rpcMs:number[];runs:number};
const OTHER_POSITIONS=300,WARMUP=3;

/** Nearest-rank percentile over a sorted copy. */
const percentile=(values:number[],p:number)=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.min(sorted.length,Math.max(1,Math.ceil(p/100*sorted.length)))-1];};
const fixed=(value:number)=>value.toFixed(1);

/** Counts and times every SQL statement the app sends through the pool. */
function sqlMeter(db:Database){
 const meter={queries:0,ms:0},query=db.pool.query.bind(db.pool);
 db.pool.query=((...args:Parameters<typeof query>)=>{
  meter.queries++;const started=performance.now(),result=query(...args) as unknown;
  if(result instanceof Promise)return result.finally(()=>{meter.ms+=performance.now()-started;});
  return result;
 }) as typeof db.pool.query;
 return meter;
}

async function measureOne(url:string,markets:number,positions:number,rpcMs:number,runs:number){
 const db=new Database(url,`measure-${randomUUID()}`,{env:{}});
 await db.migrate();
 try{
  const chain=plotChain(),viewer=Keypair.generate().publicKey,rows=await seedPlotMarkets(db,{count:markets});
  for(const row of rows)chain.addMarket({...row,state:row.phase,winner:0,totals:[600n,400n],net:960n});
  // The viewer: alternately a resolved market it won and claimed, and an open one.
  const resolved=rows.filter(row=>row.phase==='resolved'),open=rows.filter(row=>row.phase==='open');
  for(let i=0;i<positions;i++){
   const row=i%2===0?resolved[Math.floor(i/2)]:open[Math.floor(i/2)];
   if(!row)throw new Error('Not enough markets for the viewer positions');
   chain.addPosition({...row,owner:viewer,option:0,stake:100n,claimed:row.phase==='resolved'});
  }
  for(let i=0;i<OTHER_POSITIONS;i++){const row=rows[i%rows.length];chain.addPosition({...row,owner:Keypair.generate().publicKey,option:i%2,stake:10n});}
  chain.setBalance(viewer,1_000n);
  // The binding of src/cloud/plot/runtime.ts today: one query per market.
  const binding=async(broadcaster:string,prediction:string)=>{const {rows}=await db.pool.query('SELECT outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[db.namespace,broadcaster,prediction]);if(!rows.length)throw new Error('Unknown market');return {identity:twitchMarketHash(broadcaster,prediction),optionHashes:Object.fromEntries((rows[0].outcomes as string[]).map(id=>[id,twitchOutcomeHash(broadcaster,prediction,id)]))};};
  const adapter=new SolanaPlotAdapter(chain.transport,{program:chain.program,mint:chain.mint,paymentAuthority:chain.payment,resolver:chain.resolver,binding});
  const provider=fixtureProvider({config:{id:'solana-devnet',network:'test',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana'},marketIdentity:twitchMarketHash,
   account:(wallet,only)=>adapter.account(wallet,only)});
  const {token}=await new Accounts(db).walletLogin(viewer.toBase58()),meter=sqlMeter(db);
  return await withServer(cloudApp(db,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:url},provider),async base=>{
   const read=async()=>{const response=await fetch(`${base}/api/plot/v1/account`,{headers:{authorization:`Bearer ${token}`}});const body=await response.json() as {positions?:unknown[]};if(response.status!==200||body.positions?.length!==positions)throw new Error(`Unexpected account response ${response.status}`);};
   for(let i=0;i<WARMUP;i++)await read();
   chain.rpcMs=rpcMs;chain.reset();meter.queries=0;meter.ms=0;
   const times:number[]=[];
   for(let i=0;i<runs;i++){const started=performance.now();await read();times.push(performance.now()-started);}
   const keys=chain.calls.batches.reduce((sum,batch)=>sum+batch.length,0)+chain.calls.getAccountInfo+chain.calls.found;
   return {markets,rpcMs,p50:percentile(times,50),p95:percentile(times,95),max:Math.max(...times),sql:meter.queries/runs,sqlMs:meter.ms/runs,
    getMultipleAccounts:chain.calls.getMultipleAccounts/runs,getProgramAccounts:chain.calls.getProgramAccounts/runs,getAccountInfo:chain.calls.getAccountInfo/runs,accounts:keys/runs};
  });
 }finally{
  try{
   const tables=await db.query<{table_name:string}>("SELECT table_name FROM information_schema.columns WHERE table_schema='plot_private' AND column_name='namespace'");
   await db.transaction(async()=>{
    await db.query('DELETE FROM plot_private.accounts WHERE namespace=$1',[db.namespace]);
    for(const {table_name} of tables.rows)if(/^[a-z_]+$/.test(table_name))await db.query(`DELETE FROM plot_private.${table_name} WHERE namespace=$1`,[db.namespace]);
   });
  }finally{await db.close();}
 }
}

export const COLUMNS=['Markets','RPC ms','p50 ms','p95 ms','max ms','SQL/req','SQL ms/req','getMultipleAccounts/req','getProgramAccounts/req','getAccountInfo/req','Accounts read/req'];

/** One row per (markets, rpc ms), as a markdown table. */
export async function measure(options:MeasureOptions,url=process.env.PLOT_TEST_DATABASE_URL):Promise<string>{
 if(!url)throw new Error('PLOT_TEST_DATABASE_URL is required (run it through scripts/with-postgres.sh)');
 const lines=[`| ${COLUMNS.join(' | ')} |`,`|${COLUMNS.map(()=>'---').join('|')}|`];
 for(const markets of options.markets)for(const rpcMs of options.rpcMs){
  const r=await measureOne(url,markets,options.positions,rpcMs,options.runs);
  lines.push(`| ${[r.markets,r.rpcMs,fixed(r.p50),fixed(r.p95),fixed(r.max),fixed(r.sql),fixed(r.sqlMs),fixed(r.getMultipleAccounts),fixed(r.getProgramAccounts),fixed(r.getAccountInfo),fixed(r.accounts)].join(' | ')} |`);
 }
 return lines.join('\n');
}

const list=(value:string)=>value.split(',').map(item=>{if(!/^\d+$/.test(item))throw new Error(`Invalid number: ${item}`);return Number(item);});
async function main(){
 const {values}=parseArgs({options:{markets:{type:'string',default:'100,200'},positions:{type:'string',default:'2'},'rpc-ms':{type:'string',default:'0,100'},runs:{type:'string',default:'30'},out:{type:'string'}}});
 const options={markets:list(values.markets),positions:list(values.positions)[0],rpcMs:list(values['rpc-ms']),runs:list(values.runs)[0]};
 const head=execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim();
 const table=await measure(options);
 const report=[`# GET /api/plot/v1/account (commit ${head})`,'',`${options.positions} viewer positions, ${OTHER_POSITIONS} positions of other wallets, ${options.runs} sequential requests after ${WARMUP} warm-up requests. RPC ms is the simulated latency of each RPC call. SQL ms/req adds up the time of every query, which may overlap. Accounts read counts keys of batched and single reads plus accounts returned by getProgramAccounts.`,'',`Command: \`bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets ${options.markets.join(',')} --positions ${options.positions} --rpc-ms ${options.rpcMs.join(',')} --runs ${options.runs}\``,'',table,''].join('\n');
 if(values.out)writeFileSync(values.out,report);
 process.stdout.write(report);
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href)await main();
