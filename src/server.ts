// Single server entry. MARKET_MODE only changes server behavior, never which UI is served.
// Local OAuth credentials stay in the ignored server-only file, never in bundles.
import {existsSync} from 'node:fs';
// Explicit APP_ENV_FILE='' keeps isolated test servers independent of local secrets.
const envFile=process.env.APP_ENV_FILE??'.env';
if(envFile&&existsSync(envFile))process.loadEnvFile(envFile);
await import('./offchain-server.js');
