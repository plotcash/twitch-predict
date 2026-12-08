import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {dirname,join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const read=(path:string)=>readFileSync(join(root,path),'utf8');
const taskFolder='.humanlayer/tasks/issue-110-byte-usdc-adapter';

test('.env.example keeps PLOT as default and documents Byte commented out without values',()=>{
 const lines=read('.env.example').split('\n').map(line=>line.trim());
 assert.ok(lines.includes('PLOT_MARKET_PROVIDER=solana-devnet'));
 assert.ok(lines.includes('# PLOT_MARKET_PROVIDER=byte-usdc-devnet'));
 assert.ok(lines.includes('# PLOT_BYTE_API_KEY='));
 assert.ok(lines.includes('# BYTE_BASE_URL=https://app.bytearena.fun'));
 assert.ok(!lines.some(line=>/^PLOT_MARKET_PROVIDER=(?!solana-devnet$)/.test(line)));
 assert.ok(!lines.some(line=>/^#?\s*(PLOT_BYTE_API_KEY|BYTE_API_KEY)=\S/.test(line)));
});

test('BYTE_MARKETS.md describes the USDC integration',()=>{
 const doc=read('BYTE_MARKETS.md');
 for(const needle of ['byte-usdc-devnet','USDC','PLOT_BYTE_API_KEY','scripts/byte-ambiguous.ts'])assert.ok(doc.includes(needle),needle);
 assert.match(doc,/Phantom/);
 assert.match(doc,/deep link/i);
 assert.ok(!doc.includes('partner-markets.md'));
});

test('docs/deployment/byte-usdc.md covers enablement with user OK, rollback keeping the key and the evidence checklist',()=>{
 const doc=read('docs/deployment/byte-usdc.md');
 const section=(title:RegExp)=>{
  const start=doc.search(title);
  assert.ok(start>=0,String(title));
  const rest=doc.slice(start+1);
  const next=rest.search(/\n## /);
  return next<0?rest:rest.slice(0,next);
 };
 const enable=section(/^## Habilitación/m);
 assert.match(enable,/OK explícito del usuario/);
 assert.match(enable,/evidencia devnet/i);
 const rollback=section(/^## Rollback/m);
 assert.match(rollback,/solana-devnet/);
 assert.match(rollback,/mantener la key|manteniendo la key/i);
 const checklist=section(/^## Checklist de evidencia/m).split('\n### ')[0];
 assert.equal((checklist.match(/^- \[ \]/gm)??[]).length,7);
 assert.match(doc,/PLOT_MARKET_PROVIDER=byte-usdc-devnet/);
});

test('docs/plot-provider-design.md lists the valid provider ids',()=>{
 const doc=read('docs/plot-provider-design.md');
 assert.match(doc,/solana-devnet/);
 assert.match(doc,/byte-usdc-devnet/);
});

test('no Byte partner key appears in the task folder or the Byte docs',()=>{
 const files=readdirSync(join(root,taskFolder)).map(name=>join(taskFolder,name)).filter(path=>statSync(join(root,path)).isFile());
 files.push('.env.example','BYTE_MARKETS.md','docs/deployment/byte-usdc.md');
 for(const file of files)assert.doesNotMatch(read(file),/byk_[A-Za-z0-9]/,file);
});

const forbidden=['src/markets/byte/partner-client.ts','src/markets/byte/lifecycle.ts','src/markets/byte/payout.ts','src/markets/byte/ambiguous.ts','src/markets/byte/bet-builder.ts','src/markets/byte-provider.ts'];

function sources(dir:string):string[]{
 return readdirSync(join(root,dir)).flatMap(name=>{
  const path=join(dir,name);
  if(statSync(join(root,path)).isDirectory())return sources(path);
  return /\.tsx?$/.test(name)&&!name.endsWith('.d.ts')?[path]:[];
 });
}

function specifiers(source:string):string[]{
 const found:string[]=[];
 const pattern=/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;
 for(const match of source.matchAll(pattern))found.push(match[1]);
 return found;
}

function resolveImport(from:string,specifier:string):string|null{
 let base:string;
 if(specifier.startsWith('.'))base=join(dirname(from),specifier);
 else if(specifier.startsWith('@/lib/'))base=join('lib',specifier.slice(6));
 else if(specifier.startsWith('@/components/'))base=join('components',specifier.slice(13));
 else return null;
 const stem=base.replace(/\.(js|jsx|ts|tsx)$/,'');
 for(const candidate of [`${stem}.ts`,`${stem}.tsx`,join(stem,'index.ts'),join(stem,'index.tsx'),base]){
  const absolute=join(root,candidate);
  if(existsSync(absolute)&&statSync(absolute).isFile())return relative(root,absolute);
 }
 return null;
}

function reachable(entries:string[]):Map<string,string>{
 const parent=new Map<string,string>(entries.map(entry=>[entry,'']));
 const queue=[...entries];
 while(queue.length){
  const file=queue.shift()!;
  if(!/\.tsx?$/.test(file))continue;
  for(const specifier of specifiers(read(file))){
   const target=resolveImport(file,specifier);
   if(target&&!parent.has(target)){parent.set(target,file);queue.push(target);}
  }
 }
 return parent;
}

function chain(parent:Map<string,string>,file:string):string{
 const path=[file];
 for(let at=parent.get(file);at;at=parent.get(at))path.unshift(at);
 return path.join(' -> ');
}

test('the import walker follows relative and alias imports',()=>{
 const graph=reachable(['src/ui/mobile-app.tsx']);
 assert.ok(graph.has('src/markets/amount.ts'),'transitive relative import');
 assert.ok(graph.has('src/plot/plot-account-client.ts'),'cross-folder import');
 assert.deepEqual(specifiers("import a from './a.js';\nexport {b} from \"../b.js\";\nimport './c.css';\nconst d=await import('./d.js');"),['./a.js','../b.js','./c.css','./d.js']);
});

test('web code under src/ui and src/plot never reaches server-only Byte modules',()=>{
 const graph=reachable([...sources('src/ui'),...sources('src/plot')]);
 for(const file of forbidden)assert.ok(!graph.has(file),`${file} reached via ${chain(graph,file)}`);
});

test('deployment doc covers bounties: signer, USDC, escrow, partner route, PLOT_BYTE_INCENTIVES, alert',()=>{
  const doc=read('docs/deployment/byte-usdc.md');
  const start=doc.indexOf('## Bounties');
  assert.ok(start>=0,'missing Bounties section');
  const section=doc.slice(start,doc.indexOf('\n## ',start+1));
  for(const text of ['wallet del usuario','USDC','4zMMC9','BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ','POST /api/partner/markets/{pm}/incentives','PLOT_BYTE_INCENTIVES','API y en el worker','byte_incentive_rejected'])
    assert.ok(section.includes(text),`Bounties section lacks ${text}`);
});

test('DESIGN §6 has no IncentiveGoal or (optimistic)',()=>{
  const design=read('DESIGN.md');
  const start=design.indexOf('## 6.');
  const section=design.slice(start,design.indexOf('\n## 7.',start));
  assert.ok(section.includes('phone-boost-chip')&&section.includes('paid out by Byte'));
  assert.doesNotMatch(section,/IncentiveGoal|\(optimistic\)/);
});
