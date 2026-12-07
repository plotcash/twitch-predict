import {useEffect,useState} from 'react';
import {providerConfig} from '../markets/client.js';
import type {ProviderConfig} from '../markets/provider.js';
import {startupFetch} from './lib/startup-prefetch.js';

let request: Promise<ProviderConfig> | undefined;
export function useMarketProvider(enabled = true) {
 const [config,setConfig] = useState<ProviderConfig>();
 const [error,setError] = useState(false);
 useEffect(() => {
  if (!enabled) return;
  let active = true;
  request ??= providerConfig(location.origin, startupFetch).catch(error => {request = undefined; throw error;});
  void request.then(value => {if (active) setConfig(value);}, () => {if (active) setError(true);});
  return () => {active = false;};
 }, [enabled]);
 // The provider new markets use: it sets the balance, the purchase and the labels of the app.
 const current = config ? config.current ?? {id:config.id,asset:config.asset} : undefined;
 return {config,current,error};
}
