import {test} from 'node:test';
import assert from 'node:assert/strict';
import {USAGE,apiPaths,formatTable,main,parseArgs,percentile,profiles,type ApiLatency,type PageMetrics,type PerfDeps} from '../scripts/perf.js';

type Calls={page:{url:string;profile:string}[];api:{origin:string;path:string;samples:number}[];out:string[];err:string[]};

function fakeDeps(overrides:{page?:(url:URL,profile:(typeof profiles)[number])=>PageMetrics;api?:(origin:string,path:string,samples:number)=>ApiLatency}={}){
  const calls:Calls={page:[],api:[],out:[],err:[]};
  const deps:PerfDeps={
    async measurePage(url,profile){
      calls.page.push({url:url.href,profile});
      return overrides.page?.(url,profile)??{profile,ttfbMs:12.4,fcpMs:300.5,lcpMs:410.2,firstApiMs:123.4,cls:0.0123,requests:9,transferBytes:2048};
    },
    async measureApi(origin,path,samples){
      calls.api.push({origin,path,samples});
      return overrides.api?.(origin,path,samples)??{path,status:200,samples,p50Ms:20.4,p95Ms:35.6};
    },
    log:text=>calls.out.push(text),
    error:text=>calls.err.push(text),
  };
  return {deps,calls};
}

const ok=(argv:string[])=>{const result=parseArgs(argv);assert.ok(result.ok,'se esperaba ok');return result.args;};

test('parseArgs acepta una URL http(s) y usa 8 muestras por defecto',()=>{
  const args=ok(['https://plot.cash/app']);
  assert.equal(args.url.href,'https://plot.cash/app');
  assert.equal(args.samples,8);
  assert.equal(ok(['http://127.0.0.1:1358/app','--samples','3']).samples,3);
  assert.equal(ok(['--samples','100','http://localhost:3000']).samples,100);
  assert.equal(ok(['http://localhost:3000','--samples','1']).samples,1);
});

for(const argv of [[],['ftp://x'],['no-es-url'],['https://plot.cash','--samples','0'],['https://plot.cash','--samples','101'],['https://plot.cash','--samples','2.5'],['https://plot.cash','--samples','abc'],['https://plot.cash','--otra'],['https://plot.cash','https://otra.example']]){
  test(`parseArgs rechaza ${JSON.stringify(argv)} y main devuelve 2 con el uso, sin medir`,async()=>{
    const result=parseArgs(argv);
    assert.equal(result.ok,false);
    if(!result.ok)assert.ok(result.error.length>0);
    const {deps,calls}=fakeDeps();
    assert.equal(await main(argv,deps),2);
    assert.equal(calls.err.length,2);
    assert.ok(calls.err[0].length>0);
    assert.equal(calls.err[1],USAGE);
    assert.deepEqual(calls.out,[]);
    assert.deepEqual(calls.page,[]);
    assert.deepEqual(calls.api,[]);
  });
}

test('percentile usa nearest-rank',()=>{
  const values=[1,2,3,4,5,6,7,8];
  assert.equal(percentile(values,50),4);
  assert.equal(percentile(values,95),8);
  assert.equal(percentile([42],50),42);
  assert.equal(percentile([42],95),42);
  assert.equal(percentile([5,1,4,2,3],50),3);
  assert.equal(percentile([5,1,4,2,3],95),5);
});

test('percentile no modifica la entrada y lanza si está vacía',()=>{
  const values=[3,1,2];
  percentile(values,50);
  assert.deepEqual(values,[3,1,2]);
  assert.throws(()=>percentile([],50));
});

test('formatTable alinea columnas con título, encabezado y separador',()=>{
  const lines=formatTable('Título',['a','bbb'],[['xxxx','1'],['y','22']]).split('\n');
  assert.equal(lines[0],'Título');
  assert.equal(lines[1],'a     bbb');
  assert.match(lines[2],/^-+(\s+-+)*$/);
  assert.equal(lines[3],'xxxx  1');
  assert.equal(lines[4],'y     22');
});

test('main imprime la tabla Página con una fila por perfil y las columnas pedidas',async()=>{
  const {deps,calls}=fakeDeps();
  assert.equal(await main(['https://plot.cash/app'],deps),0);
  assert.deepEqual(calls.page.map(call=>call.profile),['sin límite','4G lenta + CPU ×4']);
  assert.ok(calls.page.every(call=>call.url==='https://plot.cash/app'));
  const text=calls.out.join('\n');
  const table=text.slice(text.indexOf('Página'),text.indexOf('API'));
  for(const header of ['TTFB (ms)','FCP (ms)','LCP (ms)','1er /api (ms)','CLS','requests','transferido (KB)'])assert.ok(table.includes(header),header);
  const rows=table.split('\n').filter(line=>line.startsWith('sin límite')||line.startsWith('4G lenta'));
  assert.equal(rows.length,2);
  assert.deepEqual(rows[0].trim().split(/\s{2,}/),['sin límite','12','301','410','123','0.012','9','2.0']);
});

test('una métrica ausente sale como — y no como 0',async()=>{
  const {deps,calls}=fakeDeps({page:(_url,profile)=>({profile,requests:5,transferBytes:1024,fcpMs:100})});
  assert.equal(await main(['https://plot.cash'],deps),0);
  const row=calls.out.join('\n').split('\n').find(line=>line.startsWith('sin límite'))!;
  assert.deepEqual(row.trim().split(/\s{2,}/),['sin límite','—','100','—','—','—','5','1.0']);
});

test('la tabla Página incluye "1er /api (ms)" y — si falta',async()=>{
  const {deps,calls}=fakeDeps({page:(_url,profile)=>profile==='sin límite'?{profile,lcpMs:410.2,firstApiMs:88.6,requests:1,transferBytes:1024}:{profile,lcpMs:900,requests:1,transferBytes:1024}});
  assert.equal(await main(['https://plot.cash/app'],deps),0);
  const text=calls.out.join('\n');
  const lines=text.slice(text.indexOf('Página'),text.indexOf('API')).split('\n');
  const headers=lines[1].trim().split(/\s{2,}/);
  assert.equal(headers.indexOf('1er /api (ms)'),headers.indexOf('LCP (ms)')+1);
  const column=headers.indexOf('1er /api (ms)');
  const cells=(prefix:string)=>lines.find(line=>line.startsWith(prefix))!.trim().split(/\s{2,}/);
  assert.equal(cells('sin límite')[column],'89');
  assert.equal(cells('4G lenta')[column],'—');
});

test('main imprime la tabla API con los 4 endpoints sobre el origen de la URL y 8 muestras',async()=>{
  const {deps,calls}=fakeDeps();
  assert.equal(await main(['https://plot.cash/app?x=1#h'],deps),0);
  assert.deepEqual(calls.api,apiPaths.map(path=>({origin:'https://plot.cash',path,samples:8})));
  assert.deepEqual([...apiPaths],['/live','/api/health','/api/plot/v1/markets','/api/plot/v1/config']);
  const text=calls.out.join('\n');
  const table=text.slice(text.indexOf('API'));
  for(const header of ['endpoint','status','muestras','p50 (ms)','p95 (ms)'])assert.ok(table.includes(header),header);
  const rows=table.split('\n').filter(line=>apiPaths.some(path=>line.startsWith(`${path} `)));
  assert.equal(rows.length,4);
  assert.deepEqual(rows[0].trim().split(/\s{2,}/),['/live','200','8','20','36']);
});

test('--samples llega a measureApi',async()=>{
  const {deps,calls}=fakeDeps();
  assert.equal(await main(['http://127.0.0.1:1358/app','--samples','3'],deps),0);
  assert.ok(calls.api.every(call=>call.samples===3&&call.origin==='http://127.0.0.1:1358'));
});

test('un status 503 se muestra con sus percentiles y el exit code es 0',async()=>{
  const {deps,calls}=fakeDeps({api:(_origin,path,samples)=>({path,status:path==='/api/health'?503:200,samples,p50Ms:7,p95Ms:9})});
  assert.equal(await main(['https://plot.cash'],deps),0);
  const row=calls.out.join('\n').split('\n').find(line=>line.startsWith('/api/health'))!;
  assert.deepEqual(row.trim().split(/\s{2,}/),['/api/health','503','8','7','9']);
  assert.deepEqual(calls.err,[]);
});

test('una fila con error muestra el error y — , mide el resto y devuelve 1',async()=>{
  const {deps,calls}=fakeDeps({
    page:(_url,profile)=>profile==='sin límite'?{profile,error:'net::ERR_CONNECTION_REFUSED'}:{profile,requests:3,transferBytes:512},
    api:(_origin,path,samples)=>path==='/live'?{path,error:'timeout'}:{path,status:200,samples,p50Ms:1,p95Ms:2},
  });
  assert.equal(await main(['https://plot.cash'],deps),1);
  assert.equal(calls.page.length,2);
  assert.equal(calls.api.length,4);
  const lines=calls.out.join('\n').split('\n');
  const pageRow=lines.find(line=>line.startsWith('sin límite'))!;
  assert.ok(pageRow.includes('error: net::ERR_CONNECTION_REFUSED'));
  assert.ok(pageRow.includes('—'));
  assert.ok(lines.some(line=>line.startsWith('4G lenta')&&line.trim().split(/\s{2,}/).at(-1)==='0.5'));
  const apiRow=lines.find(line=>line.startsWith('/live '))!;
  assert.deepEqual(apiRow.trim().split(/\s{2,}/),['/live','error: timeout','—','—','—']);
  assert.ok(lines.some(line=>line.startsWith('/api/health')&&line.includes('200')));
});
