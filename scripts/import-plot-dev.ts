import {importPlotDevDirectory} from '../src/cloud/import-plot-dev.js';

const directory=process.env.IMPORT_DIRECTORY;
if(!directory)throw new Error('IMPORT_DIRECTORY required');
const apply=process.env.IMPORT_APPLY==='1';
const databaseUrl=process.env.DATABASE_URL??process.env.PLOT_STAGING_DATABASE_URL;
const directDatabaseUrl=process.env.DIRECT_DATABASE_URL;
const namespace=process.env.PLOT_NAMESPACE??'plot-prod';

const result=await importPlotDevDirectory({
 directory,
 apply,
 databaseUrl,
 directDatabaseUrl,
 namespace,
 env:process.env,
});
console.log(JSON.stringify(result));
