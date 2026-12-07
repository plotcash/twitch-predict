/** Who wants to hear that an authenticated PLOT request got a 401, such as the app re-reading its session. */
const listeners=new Set<()=>void>();

export function onUnauthorized(listener:()=>void):()=>void{
 listeners.add(listener);
 return()=>{listeners.delete(listener);};
}

/** Calls every listener; one that throws does not stop the others. */
export function reportUnauthorized():void{
 for(const listener of [...listeners]){try{listener();}catch{/* each listener handles its own errors */}}
}
