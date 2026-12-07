// Regenerates the wordmark WebP files of the landing. Manual, output committed: npm run assets:images
// Input: assets/brand/plot-wordmark.jpg (1792x1008). Output: public/brand/plot-wordmark-<width>.webp for each width of src/brand.ts.
import sharp from './sharp.js';
import {writeFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {wordmarkWidths} from '../src/brand.js';

const root=fileURLToPath(new URL('../',import.meta.url));

export async function wordmarkVariants():Promise<{width:number;bytes:Uint8Array}[]>{
  return Promise.all(wordmarkWidths.map(async width=>({
    width,
    bytes:await sharp(`${root}assets/brand/plot-wordmark.jpg`).resize({width}).webp({quality:80,effort:6}).toBuffer(),
  })));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  for(const {width,bytes} of await wordmarkVariants()){
    await writeFile(`${root}public/brand/plot-wordmark-${width}.webp`,bytes);
    console.log(`public/brand/plot-wordmark-${width}.webp: ${bytes.length} B`);
  }
}
