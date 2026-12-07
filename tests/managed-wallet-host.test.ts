import test from 'node:test';
import assert from 'node:assert/strict';
import {canPreload,exposedState,importRuntime,nextPhase,RUNTIME_LOAD_ERROR,settlePendingLogin,type Phase,type Runtime} from '../src/ui/managed-wallet-provider.js';
import {disabledManagedWallet,type ManagedWalletState} from '../src/ui/managed-wallet-context.js';

const config={clientApiKey:'ck_test'};
const Runtime=(()=>null) as unknown as Runtime;
const noop=()=>{};
const ready:ManagedWalletState={enabled:true,status:'ready',address:'Addr',client:null,login:noop,logout:async()=>{}};

test('nextPhase: config con restore va a loading/restore, sin restore a idle, null a off', () => {
  assert.deepEqual(nextPhase({kind:'config'},{type:'config',config,restore:true}),{kind:'loading',config,reason:'restore'});
  assert.deepEqual(nextPhase({kind:'config'},{type:'config',config,restore:false}),{kind:'idle',config});
  assert.deepEqual(nextPhase({kind:'config'},{type:'config',config:null,restore:true}),{kind:'off'});
});

test('nextPhase: la config solo cuenta al arrancar', () => {
  const idle:Phase={kind:'idle',config};
  assert.equal(nextPhase(idle,{type:'config',config:null,restore:false}),idle);
});

test('nextPhase: request-login desde idle y failed carga con motivo login; en otras fases no cambia', () => {
  assert.deepEqual(nextPhase({kind:'idle',config},{type:'request-login'}),{kind:'loading',config,reason:'login'});
  assert.deepEqual(nextPhase({kind:'failed',config,error:'x'},{type:'request-login'}),{kind:'loading',config,reason:'login'});
  for(const phase of [{kind:'config'},{kind:'off'},{kind:'loading',config,reason:'restore'},{kind:'mounted',config,Runtime,reason:'login'}] as Phase[])
    assert.equal(nextPhase(phase,{type:'request-login'}),phase);
});

test('nextPhase: loaded monta conservando el motivo, solo desde loading', () => {
  assert.deepEqual(nextPhase({kind:'loading',config,reason:'restore'},{type:'loaded',Runtime}),{kind:'mounted',config,Runtime,reason:'restore'});
  const idle:Phase={kind:'idle',config};
  assert.equal(nextPhase(idle,{type:'loaded',Runtime}),idle);
});

test('nextPhase: fail pasa a failed desde loading y mounted, y no desde el resto', () => {
  assert.deepEqual(nextPhase({kind:'loading',config,reason:'login'},{type:'fail',error:'boom'}),{kind:'failed',config,error:'boom'});
  assert.deepEqual(nextPhase({kind:'mounted',config,Runtime,reason:'login'},{type:'fail',error:'boom'}),{kind:'failed',config,error:'boom'});
  const idle:Phase={kind:'idle',config};
  assert.equal(nextPhase(idle,{type:'fail',error:'boom'}),idle);
});

test('exposedState: config oculta el botón y off es la wallet deshabilitada', () => {
  const waiting=exposedState({kind:'config'},null,noop);
  assert.equal(waiting.enabled,false);
  assert.equal(waiting.status,'loading');
  assert.equal(exposedState({kind:'off'},null,noop),disabledManagedWallet);
});

test('exposedState: idle ofrece login y loading espera', () => {
  const requestLogin=()=>{};
  const idle=exposedState({kind:'idle',config},null,requestLogin);
  assert.deepEqual([idle.enabled,idle.status,idle.client,idle.login],[true,'logged-out',null,requestLogin]);
  const loading=exposedState({kind:'loading',config,reason:'login'},null,requestLogin);
  assert.deepEqual([loading.enabled,loading.status,loading.client],[true,'loading',null]);
});

test('exposedState en mounted publica el estado del runtime y, sin él, loading', () => {
  const mounted:Phase={kind:'mounted',config,Runtime,reason:'login'};
  assert.equal(exposedState(mounted,ready,noop),ready);
  const waiting=exposedState(mounted,null,noop);
  assert.deepEqual([waiting.enabled,waiting.status],[true,'loading']);
});

test('exposedState en mounted con el runtime restaurando deja el login en manos del host', () => {
  const requestLogin=()=>{};
  const restoring:ManagedWalletState={...ready,status:'loading',login:()=>{throw new Error('the SDK login is not usable yet');}};
  const exposed=exposedState({kind:'mounted',config,Runtime,reason:'restore'},restoring,requestLogin);
  assert.deepEqual([exposed.enabled,exposed.status,exposed.login],[true,'loading',requestLogin]);
  const loggedOut:ManagedWalletState={...ready,status:'logged-out'};
  assert.equal(exposedState({kind:'mounted',config,Runtime,reason:'restore'},loggedOut,requestLogin),loggedOut);
});

test('settlePendingLogin: un toque pendiente abre el login solo si el SDK queda logged-out', () => {
  assert.deepEqual(settlePendingLogin(true,'logged-out'),{pending:false,login:true});
  // The SDK restored a session: the tap is done and must not open the modal later, when the user logs out.
  assert.deepEqual(settlePendingLogin(true,'ready'),{pending:false,login:false});
  assert.deepEqual(settlePendingLogin(true,'error'),{pending:false,login:false});
  assert.deepEqual(settlePendingLogin(true,'logging-in'),{pending:false,login:false});
});

test('settlePendingLogin: espera mientras el SDK carga y sin toque no hace nada', () => {
  assert.deepEqual(settlePendingLogin(true,'loading'),{pending:true,login:false});
  assert.deepEqual(settlePendingLogin(true,undefined),{pending:true,login:false});
  for(const status of ['loading','logged-out','ready','error'] as const)assert.deepEqual(settlePendingLogin(false,status),{pending:false,login:false});
});

test('settlePendingLogin: restaurar a ready y desloguearse después no abre el login', () => {
  let state={pending:true,login:false};
  const logins:boolean[]=[];
  for(const status of ['loading','ready','logged-out'] as const){
    state=settlePendingLogin(state.pending,status);logins.push(state.login);
  }
  assert.deepEqual(logins,[false,false,false]);
});

test('exposedState en failed expone error y requestLogin', () => {
  const requestLogin=()=>{};
  const failed=exposedState({kind:'failed',config,error:RUNTIME_LOAD_ERROR},null,requestLogin);
  assert.deepEqual([failed.enabled,failed.status,failed.error,failed.login],[true,'error',RUNTIME_LOAD_ERROR,requestLogin]);
});

test('exposedState: logout solo hace algo en mounted con runtime', async () => {
  let called=0;
  const runtime:ManagedWalletState={...ready,logout:async()=>{called++;}};
  await exposedState({kind:'mounted',config,Runtime,reason:'restore'},runtime,noop).logout();
  assert.equal(called,1);
  for(const phase of [{kind:'config'},{kind:'idle',config},{kind:'loading',config,reason:'login'},{kind:'failed',config,error:'x'}] as Phase[])
    assert.equal(await exposedState(phase,runtime,noop).logout(),undefined);
  assert.equal(called,1);
});

test('importRuntime rechaza al vencer el tope', async () => {
  await assert.rejects(importRuntime(()=>new Promise<Runtime>(()=>{}),10),/did not load|timed out/i);
});

test('importRuntime resuelve con el runtime si el import llega a tiempo', async () => {
  assert.equal(await importRuntime(async()=>Runtime,10),Runtime);
});

test('importRuntime propaga el error del import', async () => {
  await assert.rejects(importRuntime(async()=>{throw new Error('chunk 404');},1000),/chunk 404/);
});

test('canPreload respeta Save-Data', () => {
  assert.equal(canPreload({saveData:true}),false);
  assert.equal(canPreload({saveData:false}),true);
  assert.equal(canPreload({}),true);
  assert.equal(canPreload(undefined),true);
});
