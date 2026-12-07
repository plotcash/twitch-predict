// sharp 0.35 ships its types where the "exports" map of the package does not point, so NodeNext cannot find them for `import 'sharp'`.
// Loading it through require keeps the runtime import the package intends and gives the real types.
import {createRequire} from 'node:module';
import type SharpApi from '../node_modules/sharp/lib/index.js';

const sharp=createRequire(import.meta.url)('sharp') as typeof SharpApi;
export default sharp;
