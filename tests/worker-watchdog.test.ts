import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GRACE_MS,graceOver,pid1Identity} from '../src/cloud/healthcheck.js';
import {SHUTDOWN_GRACE_MS,onShutdown} from '../src/cloud/worker-shutdown.js';

const inTemp=(run:(marker:string)=>void)=>{
  const directory=mkdtempSync(join(tmpdir(),'plot-watchdog-'));
  try{run(join(directory,'start'));}finally{rmSync(directory,{recursive:true,force:true});}
};
const NOW=1_000_000_000_000;

test('the grace period is 90 seconds',()=>assert.equal(GRACE_MS,90_000));

test('a missing marker starts the grace period and records it',()=>inTemp(marker=>{
  assert.equal(graceOver(marker,'boot:100',NOW),false);
  assert.deepEqual(JSON.parse(readFileSync(marker,'utf8')),{start:'boot:100',at:NOW});
}));

test('the same PID 1 start only passes the grace period after 90 seconds',()=>inTemp(marker=>{
  graceOver(marker,'boot:100',NOW);
  assert.equal(graceOver(marker,'boot:100',NOW+GRACE_MS-1),false);
  assert.equal(graceOver(marker,'boot:100',NOW+GRACE_MS),true);
  assert.equal(JSON.parse(readFileSync(marker,'utf8')).at,NOW);
}));

test('an old marker from another PID 1 start resets the grace period after an in-place restart',()=>inTemp(marker=>{
  writeFileSync(marker,JSON.stringify({start:'boot:100',at:NOW-1_000_000}));
  assert.equal(graceOver(marker,'boot:200',NOW),false);
  assert.deepEqual(JSON.parse(readFileSync(marker,'utf8')),{start:'boot:200',at:NOW});
  assert.equal(graceOver(marker,'boot:200',NOW+GRACE_MS),true);
}));

test('a malformed marker resets the grace period',()=>{
  for(const content of ['not json','1700000000000','null','{}','{"start":"boot:100"}','{"start":"boot:100","at":"soon"}','{"start":"boot:100","at":null}'])inTemp(marker=>{
    writeFileSync(marker,content);
    assert.equal(graceOver(marker,'boot:100',NOW),false,content);
    assert.deepEqual(JSON.parse(readFileSync(marker,'utf8')),{start:'boot:100',at:NOW},content);
  });
});

test('a custom grace period is used',()=>inTemp(marker=>{
  graceOver(marker,'s',NOW,1000);
  assert.equal(graceOver(marker,'s',NOW+999,1000),false);
  assert.equal(graceOver(marker,'s',NOW+1000,1000),true);
}));

test('the PID 1 identity combines the boot id with the start time after the last parenthesis',()=>{
  const files:Record<string,string>={
    '/proc/1/stat':'1 (node (worker) x) S 0 1 1 0 -1 4194560 100 0 0 0 5 1 0 0 20 0 11 0 987654 1000 100 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0',
    '/proc/sys/kernel/random/boot_id':'abc-123\n',
  };
  assert.equal(pid1Identity(path=>{if(path in files)return files[path];throw new Error('missing');}),'abc-123:987654');
  assert.equal(pid1Identity(path=>{if(path==='/proc/1/stat')return files[path];throw new Error('missing');}),':987654');
  assert.equal(pid1Identity(()=>{throw new Error('missing');}),'unknown');
  assert.equal(pid1Identity(()=>'garbage'),'unknown');
});

const fakeShutdown=(options:{graceMs?:number}={})=>{
  const handlers=new Map<string,()=>void>(),exits:number[]=[],timers:{callback:()=>void,ms:number,unrefs:number}[]=[];
  const target={on:(signal:string,listener:()=>void)=>{handlers.set(signal,listener);},exit:(code:number)=>{exits.push(code);}};
  const schedule=(callback:()=>void,ms:number)=>{const timer={callback,ms,unrefs:0};timers.push(timer);return {unref:()=>{timer.unrefs+=1;}};};
  let stops=0;
  onShutdown(()=>{stops+=1;},{...options,target:target as never,schedule});
  return {handlers,exits,timers,stops:()=>stops};
};

test('the shutdown handlers cover SIGTERM and SIGINT',()=>{
  assert.deepEqual([...fakeShutdown().handlers.keys()].sort(),['SIGINT','SIGTERM']);
});

test('SIGTERM stops once and a later SIGINT does nothing more',()=>{
  const shutdown=fakeShutdown();
  shutdown.handlers.get('SIGTERM')!();shutdown.handlers.get('SIGINT')!();shutdown.handlers.get('SIGTERM')!();
  assert.equal(shutdown.stops(),1);
  assert.equal(shutdown.timers.length,1);
});

test('SIGINT alone also stops',()=>{
  const shutdown=fakeShutdown();
  shutdown.handlers.get('SIGINT')!();
  assert.equal(shutdown.stops(),1);
});

test('a forced exit(1) is scheduled after 25 seconds and does not hold the process open',()=>{
  const shutdown=fakeShutdown();
  assert.equal(SHUTDOWN_GRACE_MS,25_000);
  shutdown.handlers.get('SIGTERM')!();
  assert.equal(shutdown.timers[0].ms,25_000);
  assert.equal(shutdown.timers[0].unrefs,1);
  assert.deepEqual(shutdown.exits,[]);
  shutdown.timers[0].callback();
  assert.deepEqual(shutdown.exits,[1]);
});

test('a custom grace period is scheduled',()=>{
  const shutdown=fakeShutdown({graceMs:1234});
  shutdown.handlers.get('SIGTERM')!();
  assert.equal(shutdown.timers[0].ms,1234);
});
