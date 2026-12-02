/**
 * The market list is public, so a signed-in viewer can request it while the app shell, the
 * Crossmint config and its SDK are still loading. The panel's first read consumes this response.
 */
const MARKETS_PATH='/api/plot/v1/markets';
let pending:Promise<Response>|null=null;

export function prefetchPlotMarkets(){
  pending??=fetch(MARKETS_PATH,{headers:{accept:'application/json'}});
}

/** Serves the first unfiltered market read from the prefetch; every other request uses the network. */
export const prefetchingFetch:typeof fetch=(input,init)=>{
  const raw=typeof input==='string'?input:input instanceof URL?input.href:input.url;
  const url=new URL(raw,location.origin);
  if(pending&&url.origin===location.origin&&url.pathname===MARKETS_PATH&&!url.search){
    const prefetched=pending;pending=null;
    return prefetched.catch(()=>fetch(input,init));
  }
  return fetch(input,init);
};
