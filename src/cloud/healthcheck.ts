import {readFileSync,rmSync,writeFileSync} from 'node:fs';
import {cloudConfig} from './config.js';
import {Database} from './database.js';
import {workerHealth} from './worker-health.js';
const marker='/tmp/plot-worker-healthcheck-start',graceMs=90_000;
// Docker never restarts an unhealthy container by itself. The Dockerfile sets PLOT_WORKER_STOP_UNHEALTHY=1 so that, once the 90 s start period has passed, an unhealthy worker stops PID 1 and the restart policy brings it back. Host runs never set it.
function graceOver(){
 let start:number;
 try{start=Number.parseInt(readFileSync(marker,'utf8'),10);}catch{start=NaN;}
 if(!Number.isFinite(start)){start=Date.now();try{writeFileSync(marker,String(start));}catch{console.error('Could not record the health check start');}}
 return Date.now()-start>=graceMs;
}
// The API image has its own compose health check; only the worker is judged by its lease heartbeat.
if(process.env.PLOT_PROCESS==='worker'){
 const stopUnhealthy=process.env.PLOT_WORKER_STOP_UNHEALTHY==='1';
 let database:Database|undefined,stop=false;
 try{
  const config=cloudConfig();database=new Database(config.database,config.namespace);const health=await workerHealth(database);console.log(JSON.stringify(health));
  if(!health.ok){process.exitCode=1;stop=stopUnhealthy&&graceOver();}else if(stopUnhealthy)graceOver();
 }
 catch{console.error('Worker health check failed');process.exitCode=1;}finally{await database?.close();}
 if(stop){
  console.error('Worker unhealthy past its start period; stopping the container for restart');
  try{rmSync(marker,{force:true});process.kill(1,'SIGTERM');}catch{console.error('Could not stop the worker process');}
 }
}
