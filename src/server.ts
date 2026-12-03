import {existsSync} from 'node:fs';
const envFile=process.env.APP_ENV_FILE??'.env';
if(envFile&&existsSync(envFile))process.loadEnvFile(envFile);
await import('./cloud/server.js');
