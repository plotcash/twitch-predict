// Operator CLI: resolves an ambiguous Byte market creation (CA-7). Devnet only.
// Usage: npx tsx scripts/byte-ambiguous.ts associate <broadcaster> <prediction> <pm_…>
//        npx tsx scripts/byte-ambiguous.ts absent <broadcaster> <prediction>
// Needs the cloud environment (DATABASE_URL, AUTH_ORIGIN, PLOT_NAMESPACE); associate also needs PLOT_BYTE_API_KEY
// (or BYTE_API_KEY) and PLOT_TEST_RPC_URL. The key is read from the environment and never printed.
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Connection} from '@solana/web3.js';
import {cloudConfig} from '../src/cloud/config.js';
import {Database} from '../src/cloud/database.js';
import {associateByteMarket,declareByteMarketAbsent,type ByteAmbiguousDeps} from '../src/markets/byte/ambiguous.js';
import {BytePartnerClient} from '../src/markets/byte/partner-client.js';
import {DEVNET_GENESIS} from '../src/markets/byte/program.js';

const USAGE='Usage: byte-ambiguous.ts associate <broadcaster> <prediction> <pm_…> | absent <broadcaster> <prediction>';
type CliConnection=ByteAmbiguousDeps['connection']&{getGenesisHash():Promise<string>};

/** Returns the exit code. Prints only the result, or the reason it failed. */
export async function main(argv=process.argv.slice(2),env:NodeJS.ProcessEnv=process.env,deps:{fetch?:typeof fetch;connection?:CliConnection}={}):Promise<number>{
  const key=env.PLOT_BYTE_API_KEY||env.BYTE_API_KEY;
  const say=(text:string)=>key?text.split(key).join('[redacted]'):text;
  const [command,broadcaster,prediction,pm]=argv;
  const valid=!!broadcaster&&!!prediction&&((command==='associate'&&!!pm&&argv.length===4)||(command==='absent'&&argv.length===3));
  if(!valid){console.error(USAGE);return 1;}
  let database:Database|undefined;
  try{
    const config=cloudConfig(env);
    database=new Database(config.database,config.namespace,{directUrl:config.directDatabase,env});
    if(command==='absent'){
      await declareByteMarketAbsent(database,{broadcaster,prediction});
      console.log(`${broadcaster}/${prediction}: marked absent on Byte; the next cycle creates it once.`);
      return 0;
    }
    if(!key)throw new Error('Set PLOT_BYTE_API_KEY (or BYTE_API_KEY) in the environment.');
    let connection=deps.connection;
    if(!connection){
      if(!env.PLOT_TEST_RPC_URL)throw new Error('Set PLOT_TEST_RPC_URL in the environment.');
      connection=new Connection(env.PLOT_TEST_RPC_URL,'confirmed');
    }
    if(await connection.getGenesisHash()!==DEVNET_GENESIS)throw new Error('The RPC is not Solana devnet.');
    const partner=new BytePartnerClient({key,base:env.BYTE_BASE_URL||undefined,fetch:deps.fetch});
    await associateByteMarket({database,partner,connection},{broadcaster,prediction,pm});
    console.log(`${broadcaster}/${prediction}: linked to ${pm}.`);
    return 0;
  }catch(error){
    console.error(say(error instanceof Error?error.message:'Unknown error'));
    return 1;
  }finally{await database?.close();}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().then(code=>{process.exitCode=code;},()=>{process.exitCode=1;});
}
