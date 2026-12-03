/**
 * Runs `task` again and again, each run starting `delay()` ms after the previous one ended. A hidden
 * tab stops asking and runs once as soon as it is visible again. Returns the function that stops it.
 */
export function poll(task:()=>Promise<unknown>,delay:()=>number,firstDelay=0):()=>void{
 let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
 const run=async()=>{
  if(stopped)return;
  if(document.hidden){document.addEventListener('visibilitychange',wake);return;}
  try{await task();}catch{/* each task shows its own errors */}
  if(!stopped)timer=setTimeout(()=>void run(),delay());
 };
 const wake=()=>{if(!document.hidden){document.removeEventListener('visibilitychange',wake);void run();}};
 if(firstDelay)timer=setTimeout(()=>void run(),firstDelay);else void run();
 return()=>{stopped=true;clearTimeout(timer);document.removeEventListener('visibilitychange',wake);};
}
