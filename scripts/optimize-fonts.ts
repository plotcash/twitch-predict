// Regenerates the subset fonts of / and /app. Manual, output committed: npm run assets:fonts
// Input: the full fonts in assets/fonts/. Output: public/fonts/*.woff2 (byte for byte reproducible, tests/static-assets.test.ts).
import subsetFont_ from 'subset-font';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const range=(from:number,to:number)=>Array.from({length:to-from+1},(_,index)=>String.fromCodePoint(from+index)).join('');

/** Characters kept in the subset. Anything else falls back glyph by glyph to system-ui. */
export const FONT_TEXT=range(0x20,0x7e)+range(0xa0,0xff)+'–—‘’‚“”„•…′″‹›€™←↑→↓↗−'+'   '+'●�';
/** OpenType features kept; `tnum` backs the tabular-nums figures DESIGN.md requires. */
export const FONT_FEATURES=['ccmp','locl','mark','mkmk','kern','liga','calt','rlig','rvrn','tnum'] as const;

type Axis=number|{min:number;max:number};
export const fonts:{source:string;target:string;axes:Record<string,Axis>}[]=[
  // opsz stays free: the landing h1 (36-68 px) renders with optical size 32.
  {source:'assets/fonts/inter.woff2',target:'public/fonts/inter.woff2',axes:{wght:{min:400,max:800}}},
  {source:'assets/fonts/space-grotesk.woff2',target:'public/fonts/space-grotesk.woff2',axes:{wght:{min:400,max:700}}},
];

// Hinting stays: on Linux Chrome (headless included) the unhinted subset rounds advances differently and the body text spaces unevenly.
export async function subsetFont(spec:(typeof fonts)[number]):Promise<Uint8Array>{
  const source=await readFile(`${root}${spec.source}`);
  return subsetFont_(source,FONT_TEXT,{targetFormat:'woff2',keepFeatures:[...FONT_FEATURES],variationAxes:spec.axes});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  for(const spec of fonts){
    const bytes=await subsetFont(spec);
    await writeFile(`${root}${spec.target}`,bytes);
    console.log(`${spec.target}: ${bytes.length} B`);
  }
}
