/**
 * A stand-in for the `crossmint-runtime` chunk, served by `page.route`. The real SDK validates the
 * client key signature in the browser, so E2E without a real key cannot mount it. This module
 * implements only the contract the host depends on: a default component that receives
 * `{clientApiKey,prefetchOAuthUrls,onState}` and publishes a managed-wallet state with `onState`.
 * It proves the host, not the SDK. It has no imports so it can be fulfilled as a single file.
 *
 * Knobs and probes on `window`: `__stubStatus` (status to publish, default `logged-out`),
 * `__stubPrefetch` (the `prefetchOAuthUrls` prop it received) and `__stubLogins` (calls to `login()`).
 */
export const crossmintStubSource=`
let published=false;
export default function CrossmintStub(props){
  if(!published){
    published=true;
    window.__stubPrefetch=props.prefetchOAuthUrls;
    queueMicrotask(()=>props.onState({
      enabled:true,
      status:window.__stubStatus??'logged-out',
      client:null,
      login(){window.__stubLogins=(window.__stubLogins??0)+1;},
      logout:async()=>{},
    }));
  }
  return null;
}
`;

export type StubWindow=Window&{__stubStatus?:string;__stubPrefetch?:boolean;__stubLogins?:number};
