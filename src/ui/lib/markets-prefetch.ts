import {startupFetch} from './startup-prefetch.js';

/** The entry already launches the markets read (see mobile-entry.tsx); kept so callers need no change. */
export function prefetchPlotMarkets(){}

/** Serves the first unfiltered market read from the entry's request; every other request uses the network. */
export const prefetchingFetch:typeof fetch=startupFetch;
