/**
 * A stand-in for the `crossmint-runtime` chunk, served by `page.route`. The real SDK validates the
 * client key signature in the browser, so E2E without a real key cannot mount it. This module
 * implements only the contract the host depends on: a default component that receives
 * `{clientApiKey,prefetchOAuthUrls,onState}` and publishes a managed-wallet state with `onState`.
 * It proves the host, not the SDK. It has no imports so it can be fulfilled as a single file.
 *
 * Knobs and probes on `window`: `__stubStatus` (status to publish, default `logged-out`),
 * `__stubHold` (publish `loading`, like the SDK restoring a session, until `__stubSettle(status)` is called),
 * `__stubPrefetch` (the `prefetchOAuthUrls` prop it received) and `__stubLogins` (calls to `login()`).
 */
export const crossmintStubSource=`
let published=false;
export default function CrossmintStub(props){
  if(!published){
    published=true;
    window.__stubPrefetch=props.prefetchOAuthUrls;
    const publish=status=>props.onState({
      enabled:true,
      status,
      client:null,
      login(){window.__stubLogins=(window.__stubLogins??0)+1;},
      logout:async()=>{},
    });
    if(window.__stubHold){window.__stubSettle=publish;queueMicrotask(()=>publish('loading'));}
    else queueMicrotask(()=>publish(window.__stubStatus??'logged-out'));
  }
  return null;
}
`;

export type StubWindow=Window&{__stubStatus?:string;__stubHold?:boolean;__stubSettle?:(status:string)=>void;__stubPrefetch?:boolean;__stubLogins?:number};
