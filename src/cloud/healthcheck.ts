import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {cloudConfig} from './config.js';
import {Database} from './database.js';
import {workerHealth} from './worker-health.js';
export const GRACE_MS=90_000,MARKER='/tmp/plot-worker-healthcheck-start';
// What identifies this run of the container's main process. /proc/1/stat field 22 is its start time; after the last ")" the fields begin at the third one.
export function pid1Identity(read:(path:string)=>string=path=>readFileSync(path,'utf8')){
 try{
  const stat=read('/proc/1/stat'),fields=stat.slice(stat.lastIndexOf(')')+1).trim().split(/\s+/),start=fields[19];
  if(!start)return 'unknown';
  let boot='';
  try{boot=read('/proc/sys/kernel/random/boot_id').trim();}catch{boot='';}
  return `${boot}:${start}`;
 }catch{return 'unknown';}
}
// The marker lives in the container's writable layer, which survives an in-place restart, so it only counts for the PID 1 run that wrote it.
export function graceOver(marker:string,start:string,now:number,graceMs=GRACE_MS){
 let at=NaN;
 try{
  const saved=JSON.parse(readFileSync(marker,'utf8')) as {start?:unknown,at?:unknown};
  if(saved&&saved.start===start&&typeof saved.at==='number'&&Number.isFinite(saved.at))at=saved.at;
 }catch{at=NaN;}
 if(!Number.isFinite(at)){at=now;try{writeFileSync(marker,JSON.stringify({start,at}));}catch{console.error('Could not record the health check start');}}
 return now-at>=graceMs;
}
// Docker never restarts an unhealthy container by itself. The Dockerfile sets PLOT_WORKER_STOP_UNHEALTHY=1 so that, once the 90 s start period has passed, an unhealthy worker stops PID 1 and the restart policy brings it back. Host runs never set it.
async function main(){
 // The API image has its own compose health check; only the worker is judged by its lease heartbeat.
 if(process.env.PLOT_PROCESS!=='worker')return;
 const stopUnhealthy=process.env.PLOT_WORKER_STOP_UNHEALTHY==='1';
 let database:Database|undefined,stop=false;
 try{
  const config=cloudConfig();database=new Database(config.database,config.namespace);const health=await workerHealth(database);console.log(JSON.stringify(health));
  if(!health.ok){process.exitCode=1;stop=stopUnhealthy&&graceOver(MARKER,pid1Identity(),Date.now());}else if(stopUnhealthy)graceOver(MARKER,pid1Identity(),Date.now());
 }
 catch{console.error('Worker health check failed');process.exitCode=1;}finally{await database?.close();}
 if(stop){
  console.error('Worker unhealthy past its start period; stopping the container for restart');
  try{process.kill(1,'SIGTERM');}catch{console.error('Could not stop the worker process');}
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
