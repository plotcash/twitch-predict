import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {transformSync} from 'esbuild';
import {FONT_TEXT,fonts,subsetFont} from '../scripts/optimize-fonts.js';

const read=(path:string)=>readFileSync(path,'utf8');
const walk=(dir:string):string[]=>readdirSync(dir).flatMap(name=>{
  const path=join(dir,name);
  return statSync(path).isDirectory()?walk(path):[path];
});

/** `@font-face` blocks of a stylesheet as {family, weight, display, src}. */
function fontFaces(css:string){
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([,body])=>{
    const prop=(name:string)=>new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+)`).exec(body!)?.[1]?.trim().replace(/\s+/g,' ');
    return {family:prop('font-family')?.replace(/["']/g,''),weight:prop('font-weight'),display:prop('font-display'),src:prop('src')};
  });
}

test('fonts for / and /app weigh less than 60 KB',()=>{
  const total=fonts.reduce((sum,font)=>sum+statSync(font.target).size,0);
  assert.equal(fonts.length,2);
  assert.ok(total<61_440,`inter + space-grotesk weigh ${total} B, the cap is 61440 B (fallback: pin opsz=14 in optimize-fonts.ts)`);
});

test('font faces declare 400 800 and 400 700 with swap',()=>{
  const inter=fontFaces(read('src/ui/theme.css')).filter(face=>face.family==='Inter');
  assert.equal(inter.length,1);
  assert.equal(inter[0]!.weight,'400 800');
  assert.equal(inter[0]!.display,'swap');
  for(const file of ['src/ui/plot.css','src/ui/resolution-card.css','public/mobile-app.css']){
    const faces=fontFaces(read(file)).filter(face=>face.family==='Space Grotesk');
    assert.equal(faces.length,1,`${file} declares one Space Grotesk face`);
    assert.equal(faces[0]!.weight,'400 700',file);
    assert.equal(faces[0]!.display,'swap',file);
  }
});

test('OFL licenses are still published',()=>{
  for(const file of ['Fraunces-OFL.txt','OFL.txt','spacegrotesk-OFL.txt'])assert.ok(existsSync(`public/fonts/${file}`),`public/fonts/${file}`);
  for(const file of ['archivoblack-OFL.txt','spacegrotesk-OFL.txt'])assert.ok(existsSync(`public/showcase-fonts/${file}`),`public/showcase-fonts/${file}`);
});

test('every character the UI writes is in FONT_TEXT',()=>{
  const sources=[...walk('src/ui'),...walk('components'),'src/brand.ts'];
  const outside=new Map<string,Set<string>>();
  const check=(text:string,file:string)=>{
    for(const char of text){
      const code=char.codePointAt(0)!;
      if(code<=0x7e||FONT_TEXT.includes(char))continue;
      if(!outside.has(char))outside.set(char,new Set());
      outside.get(char)!.add(file);
    }
  };
  for(const file of sources){
    // minify drops comments, so only text the browser can draw is left.
    if(/\.tsx?$/.test(file))check(transformSync(read(file),{loader:file.endsWith('x')?'tsx':'ts',minify:true,charset:'utf8'}).code,file);
    else if(file.endsWith('.css'))check(transformSync(read(file),{loader:'css',minify:true,charset:'utf8'}).code,file);
  }
  for(const file of ['public/landing.css','public/mobile-app.css','public/funding.css','public/exclamation-fade.css'])check(transformSync(read(file),{loader:'css',minify:true,charset:'utf8'}).code,file);
  for(const file of ['public/landing.html','public/index.html'])check(read(file).replace(/<!--[\s\S]*?-->/g,''),file);
  const report=[...outside].map(([char,files])=>`U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4,'0')} ${char} in ${[...files].slice(0,3).join(', ')}`);
  assert.deepEqual(report,[],'add these characters to FONT_TEXT in scripts/optimize-fonts.ts and run npm run assets:fonts');
});

test('subsetting the sources reproduces the committed fonts byte for byte',async()=>{
  for(const font of fonts){
    const bytes=await subsetFont(font);
    assert.ok(Buffer.from(bytes).equals(readFileSync(font.target)),`${font.target} differs from subsetting ${font.source}: run npm run assets:fonts`);
  }
});

test('no ttf is published in public/fonts or public/showcase-fonts',()=>{
  // archivo-black.ttf is the only TTF a showcase still loads.
  const ttf=[...walk('public/fonts'),...walk('public/showcase-fonts')].filter(file=>file.endsWith('.ttf'));
  assert.deepEqual(ttf,['public/showcase-fonts/archivo-black.ttf']);
  for(const file of ['inter','fraunces','space-grotesk'])assert.ok(existsSync(`assets/fonts/${file}.ttf`),`assets/fonts/${file}.ttf keeps the original`);
  const referenced=[...walk('public'),...walk('src'),...walk('components')]
    .filter(file=>/\.(css|html|tsx?)$/.test(file)&&!file.startsWith('public/pitch/'))
    .flatMap(file=>[...read(file).matchAll(/[\w./-]+\.ttf/g)].map(([name])=>`${file}: ${name}`))
    .filter(line=>!line.endsWith('archivo-black.ttf'));
  assert.deepEqual(referenced,[]);
});

test('wordmark variants have the declared widths',async()=>{
  const {default:sharp}=await import('../scripts/sharp.js');
  const {wordmarkWidths}=await import('../src/brand.js');
  for(const width of wordmarkWidths){
    const meta=await sharp(`public/brand/plot-wordmark-${width}.webp`).metadata();
    assert.equal(meta.format,'webp');
    assert.equal(meta.width,width);
    assert.equal(meta.height,Math.round(width*1008/1792));
  }
  // The 1575 candidate is the largest the page ever asks for: it must stay well under the JPG it replaces.
  assert.ok(statSync('public/brand/plot-wordmark-1575.webp').size<20*1024);
});

test('regenerating the wordmark reproduces the committed webp files',async()=>{
  const {wordmarkVariants}=await import('../scripts/optimize-images.js');
  for(const {width,bytes} of await wordmarkVariants())assert.equal(Buffer.compare(Buffer.from(bytes),readFileSync(`public/brand/plot-wordmark-${width}.webp`)),0,`plot-wordmark-${width}.webp differs: run npm run assets:images`);
});
