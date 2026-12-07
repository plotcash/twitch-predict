import {cloudConfig} from './config.js';
import {Database} from './database.js';
import {cloudApp} from './app.js';
import {marketStreamHub} from './market-stream.js';
import {analyticsFromEnv} from './analytics.js';
import {createMarketProviders} from '../markets/factory.js';
const config=cloudConfig(),documents=new Database(config.database,config.namespace,{directUrl:config.directDatabase}),analytics=analyticsFromEnv();
await documents.migrate();
const runtime=await createMarketProviders(documents,process.env,analytics).catch(()=>{console.error('PLOT test runtime configuration or RPC unavailable');process.exit(1);});
const marketStreams=marketStreamHub(),app=cloudApp(documents,process.env,runtime,{analytics,marketStreams});
const server=app.listen(Number(process.env.PORT??3000),'0.0.0.0',()=>console.log('Plot API ready'));
// Open market streams never finish on their own: end them first, or close() waits for them until the forced exit.
process.on('SIGTERM',()=>{marketStreams.closeAll();server.close(()=>{void Promise.all([documents.close(),runtime?.close(),analytics.close()]);});setTimeout(()=>process.exit(1),25000).unref();});
