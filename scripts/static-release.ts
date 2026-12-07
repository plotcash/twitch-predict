// Pure helpers of the web release (no I/O): name files after their content and tell each HTML which ones are current.
// scripts/build.ts owns the files; tests/static-release.test.ts covers these functions.
import {createHash} from 'node:crypto';
import {posix} from 'node:path';
import type {Metafile} from 'esbuild';

/** Extensions the release publishes under a hashed name. */
export const PUBLISHED_EXTENSIONS=['css','js','webp','png','jpg','svg','woff2','ttf','avif','ico'] as const;
const extensions=PUBLISHED_EXTENSIONS.join('|');
const assetPath=new RegExp(`\\.(?:${extensions})$`);
/** A name already carrying its hash, or a chunk esbuild named after its content. */
export const ALREADY_HASHED=/\.[0-9a-f]{12}\.[a-z0-9]+$/;

/** '/fonts/inter.woff2' + bytes -> '/fonts/inter.3f2a9c0d1b4e.woff2' (first 12 hex of the sha256). */
export function hashedName(path:string,bytes:Uint8Array){
 const digest=createHash('sha256').update(bytes).digest('hex').slice(0,12);
 const dot=path.lastIndexOf('.');
 return `${path.slice(0,dot)}.${digest}${path.slice(dot)}`;
}

/** Splits '/x.css?v=1#f' into the path and what follows it. */
const splitSuffix=(reference:string)=>{const at=reference.search(/[?#]/);return at<0?{path:reference,suffix:''}:{path:reference.slice(0,at),suffix:reference.slice(at)};};
/** The query a page used to add by hand ('?v=english-1'): the content hash in the name replaces it. */
const withoutVersion=(suffix:string)=>suffix.replace(/^\?v=[^#&]*(?=#|$)/,'');

/** Rewrites every url(...) of a stylesheet. Relative urls resolve against cssPath; data:, http(s):, '//', '#' and anything publish does not know stay as written. Quotes and ?# suffixes are kept. */
export function rewriteCssUrls(css:string,cssPath:string,publish:(path:string)=>string|undefined){
 return css.replace(/url\(\s*(["']?)([^"')]*?)\1\s*\)/g,(whole,quote:string,reference:string)=>{
  if(!reference||reference.startsWith('#')||reference.startsWith('//')||/^[a-z][a-z0-9+.-]*:/i.test(reference))return whole;
  const {path,suffix}=splitSuffix(reference);
  const absolute=path.startsWith('/')?path:posix.join(posix.dirname(cssPath),path);
  const published=publish(absolute);
  return published?whole.replace(quote+reference+quote,`${quote}${published}${suffix}${quote}`):whole;
 });
}

/** Rewrites one absolute reference to a release asset: the published name, or the plain path without a leftover ?v=. Anything else is returned as it came. */
function rewriteReference(reference:string,publish:(path:string)=>string|undefined){
 if(!reference.startsWith('/')||reference.startsWith('//'))return reference;
 const {path,suffix}=splitSuffix(reference);
 if(!assetPath.test(path))return reference;
 return `${publish(path)??path}${withoutVersion(suffix)}`;
}

/** Rewrites href, src and imagesrcset values that are absolute paths to assets. Relative and external references stay. */
export function rewriteHtmlRefs(html:string,publish:(path:string)=>string|undefined){
 return html.replace(/(\s(?:href|src|imagesrcset|srcset)=")([^"]*)"/g,(_whole,start:string,value:string)=>{
  if(/srcset=/.test(start))return `${start}${value.split(',').map(candidate=>{const [url,...descriptor]=candidate.trim().split(/\s+/);return [rewriteReference(url,publish),...descriptor].join(' ');}).join(', ')}"`;
  return `${start}${rewriteReference(value,publish)}"`;
 });
}

/** Chunks a page needs before it can start: the entry's static imports, recursively. Dynamic imports (Crossmint) are left out. Returns web paths such as '/chunks/x-ABCDEFGH.js'; the entry itself is not included. */
export function staticClosure(metafile:Metafile,entryOut:string){
 const seen=new Set<string>(),order:string[]=[];
 const visit=(output:string)=>{
  for(const item of metafile.outputs[output]?.imports??[]){
   if(item.kind!=='import-statement'||item.external||seen.has(item.path))continue;
   seen.add(item.path);order.push(item.path.replace(/^public(?=\/)/,''));visit(item.path);
  }
 };
 visit(entryOut);
 return order;
}

/** What `entryOut` downloads before it can start: its static closure plus the chunk it imports with an unconditional `import()` of `startupInput` (an esbuild input such as 'src/ui/mobile-main.tsx') and that chunk's own static closure. Other dynamic imports are left out. Throws when the entry no longer imports `startupInput`, so a refactor cannot silently drop the preloads. */
export function initialClosure(metafile:Metafile,entryOut:string,startupInput:string){
 const startup=(metafile.outputs[entryOut]?.imports??[]).find(item=>item.kind==='dynamic-import'&&!item.external&&metafile.outputs[item.path]?.entryPoint===startupInput);
 if(!startup)throw new Error(`${entryOut} does not import ${startupInput} dynamically`);
 const order=staticClosure(metafile,entryOut),chunk=startup.path.replace(/^public(?=\/)/,'');
 for(const path of [chunk,...staticClosure(metafile,startup.path)])if(!order.includes(path))order.push(path);
 return order;
}

/** Puts the tags, one per line, right before </head>. */
export function injectHead(html:string,tags:string[]){
 const end=html.search(/<\/head>/i);
 if(end<0)throw new Error('Cannot inject into a page without </head>');
 const before=html.slice(0,end);
 return `${before}${before.endsWith('\n')?'':'\n'}${tags.join('\n')}\n${html.slice(end)}`;
}

const attribute=(value:string)=>value.replaceAll('&','&amp;').replaceAll('"','&quot;');
export const modulePreloadTag=(href:string)=>`<link rel="modulepreload" href="${href}">`;
export const imagePreloadTag=(image:{srcSet:string;sizes:string})=>`<link rel="preload" as="image" imagesrcset="${attribute(image.srcSet)}" imagesizes="${attribute(image.sizes)}" fetchpriority="high">`;
/** What the page's JS reads through assetUrl(): the published name of each file it asks for by path. */
export const assetsMetaTag=(assets:Record<string,string>)=>`<meta name="plot-assets" content='${JSON.stringify(assets).replaceAll("'",'&#39;')}'>`;

/** Fails the build when a page keeps a ?v= or points at an asset the release does not have. */
export function assertReleaseRefs(html:string,file:string,exists:(path:string)=>boolean){
 const stale=html.match(/[^\s"'=<>]*\?v=[^\s"'<>]*/);
 if(stale)throw new Error(`${file}: ${stale[0]}`);
 for(const [,value] of html.matchAll(/\s(?:href|src|imagesrcset|srcset)="([^"]*)"/g)){
  for(const candidate of value.split(',')){
   const reference=candidate.trim().split(/\s+/)[0];
   if(!reference.startsWith('/')||reference.startsWith('//'))continue;
   const {path}=splitSuffix(reference);
   if(assetPath.test(path)&&!exists(path))throw new Error(`${file}: ${reference}`);
  }
 }
}
