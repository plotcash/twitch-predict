export type ShutdownTarget={on(signal:'SIGTERM'|'SIGINT',listener:()=>void):unknown,exit(code:number):unknown};
export type ShutdownOptions={graceMs?:number,target?:ShutdownTarget,schedule?:(callback:()=>void,ms:number)=>{unref():unknown}};
export const SHUTDOWN_GRACE_MS=25_000;
// A loop stuck in a hung call would keep the process alive forever; the forced exit lets the restart policy bring the worker back.
export function onShutdown(stop:()=>void,options:ShutdownOptions={}){
 const target:ShutdownTarget=options.target??process,schedule=options.schedule??((callback:()=>void,ms:number)=>setTimeout(callback,ms)),graceMs=options.graceMs??SHUTDOWN_GRACE_MS;
 let signalled=false;
 const handle=()=>{
  if(signalled)return;
  signalled=true;
  stop();
  schedule(()=>{target.exit(1);},graceMs).unref();
 };
 target.on('SIGTERM',handle);target.on('SIGINT',handle);
}
