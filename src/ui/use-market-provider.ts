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
 return {config,error};
}
