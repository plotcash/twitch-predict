import {cloudConfig} from './config.js';
import {Database} from './database.js';
const config=cloudConfig(),database=new Database(config.database,config.namespace);
try{await database.query('SELECT 1');const heartbeat=await database.heartbeat();console.log(JSON.stringify({database:true,provider:process.env.PLOT_MARKET_PROVIDER??'solana-devnet',worker:heartbeat?.active??false}));}
catch{console.error('Cloud probe failed');process.exitCode=1;}finally{await database.close();}
