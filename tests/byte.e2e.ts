import {test,expect,type Page} from '@playwright/test';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {resolve} from 'node:path';
import {phantomProvider,testWallet} from './fixtures/phantom.js';
import type {Transaction} from '@solana/web3.js';
import type {DisplayByteMarket} from '../src/byte-model.js';

test.skip(process.env.MARKET_MODE==='solana','byte integration uses the points authentication server');
type Fixture={markets:DisplayByteMarket[];signatures:Record<string,unknown>;broadcasts:number;resolutions:number;invalidations:number;syncs:number;pending?:boolean;partnerError?:number;genesis?:string};
const path=resolve('test-results/byte-fixture.json');
async function readFixture():Promise<Fixture>{return JSON.parse(await readFile(path,'utf8'));}
async function changeFixture(change:(state:Fixture)=>void){const state=await readFixture();change(state);await writeFile(path+'.test',JSON.stringify(state));await rename(path+'.test',path);}
test.beforeEach(async()=>{await writeFile(path+'.test',JSON.stringify({markets:[],signatures:{},broadcasts:0,resolutions:0,invalidations:0,syncs:0}));await rename(path+'.test',path);});
async function createMarket(page:Page,title='¿Gana la próxima partida?'){
  await page.goto('/byte');await page.getByRole('button',{name:'Operador',exact:true}).click();
  await page.getByLabel('Canal de Twitch',{exact:true}).fill('fixture_streamer');await page.getByLabel('Pregunta',{exact:true}).fill(title);
  await page.getByLabel('Reglas de resolución',{exact:true}).fill('Gana si el marcador final de la próxima partida muestra victoria. Evidencia: VOD del canal.');
  await page.getByRole('button',{name:'Crear mercado en devnet',exact:true}).click();await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
  return (await readFixture()).markets.at(-1)!;
}
async function connectWallet(page:Page,rejectTransaction=false){
  const wallet=testWallet();await phantomProvider(page,wallet);
  await page.exposeBinding('__byteSign',(_source,message:number[])=>wallet.sign(message));
  await page.addInitScript(({rejectTransaction})=>{
    type Provider={signTransaction(tx:Transaction):Promise<Transaction>};
    const w=window as unknown as {phantom:{solana:Provider};__byteSign(message:number[]):Promise<number[]>};
    w.phantom.solana.signTransaction=async(tx:Transaction)=>{
      if(rejectTransaction)throw Object.assign(new Error('Rejected'),{code:4001});
      const signature=new Uint8Array(await w.__byteSign(Array.from(tx.serializeMessage())));
      tx.addSignature(tx.feePayer!,signature as never);return tx;
    };
  },{rejectTransaction});
  await page.reload();await page.getByRole('button',{name:'Conectar Phantom',exact:true}).click();await expect(page.getByText('Wallet conectada.',{exact:false})).toBeVisible();return wallet;
}
test('create → real wallet signatures → byte instruction → sync → close → resolve → observe automatic payout',async({page})=>{
  const market=await createMarket(page);await connectWallet(page);
  const card=page.locator(`[data-market-id="${market.id}"]`);await card.getByLabel('Importe en SOL devnet').fill('0.012345678');
  await card.getByRole('button',{name:'Apostar a Sí',exact:true}).click();
  await expect.poll(async()=>(await readFixture()).syncs).toBeGreaterThan(0);await expect(card.getByText('Apuesta confirmada en Solana.',{exact:true})).toHaveCount(0);
  const state=await readFixture();expect(state.broadcasts).toBe(1);expect(state.markets[0].pools[0]).toBe(12345678);expect(state.syncs).toBeGreaterThan(0);
  await page.getByRole('button',{name:'Mis apuestas',exact:true}).click();await expect(page.locator('.byte-receipt')).toContainText('Confirmada');await expect(page.locator('.byte-receipt a')).toHaveAttribute('href',/cluster=devnet/);
  await changeFixture(s=>{s.markets[0].closeMs=Date.now()-1;s.markets[0].bettable=false;s.markets[0].resolvable=true;});
  await page.getByRole('button',{name:'Mercados',exact:true}).click();await page.getByRole('button',{name:'Actualizar mercados',exact:true}).click();await expect(card.getByText('Esperando resultado',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Operador',exact:true}).click();await page.getByLabel(`Evidencia o motivo de ${market.title}`).fill('https://twitch.tv/videos/123 · minuto 12:31, marcador final de victoria.');
  await page.getByRole('button',{name:'Resolver mercado',exact:true}).click();await page.getByRole('button',{name:'Confirmar decisión',exact:true}).click();
  await expect(page.getByText('Esperando distribución automática de byte.',{exact:false})).toBeVisible();expect((await readFixture()).resolutions).toBe(1);
  await changeFixture(s=>{s.markets[0].chain.settled=true;});await page.getByRole('button',{name:'Mercados',exact:true}).click();await page.getByRole('button',{name:'Actualizar mercados',exact:true}).click();await expect(card.getByText('Pagos o reembolsos completados en cadena.',{exact:true})).toBeVisible();
  await page.screenshot({path:'test-results/byte-market-settled.png',fullPage:true});
});
test('wallet rejection broadcasts nothing; invalidation requires evidence and explicit confirmation',async({page})=>{
  const market=await createMarket(page,'¿Se completa el desafío?');await connectWallet(page,true);
  const card=page.locator(`[data-market-id="${market.id}"]`);await card.getByRole('button',{name:'Apostar a Sí',exact:true}).click();
  await expect(card.getByRole('alert')).toContainText('Cancelaste');expect((await readFixture()).broadcasts).toBe(0);
  await page.getByRole('button',{name:'Operador',exact:true}).click();await expect(page.getByRole('button',{name:'Resolver mercado',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Anular y reembolsar',exact:true})).toBeDisabled();
  await page.getByLabel(`Evidencia o motivo de ${market.title}`).fill('Se canceló el desafío por desconexión del streamer.');await page.getByRole('button',{name:'Anular y reembolsar',exact:true}).click();expect((await readFixture()).invalidations).toBe(0);
  await page.getByRole('button',{name:'Confirmar decisión',exact:true}).click();await expect(page.getByText('Anulado.',{exact:false})).toBeVisible();expect((await readFixture()).invalidations).toBe(1);
});
test('pending signature survives reload, blocks duplicate bets and can be confirmed later',async({page})=>{
  const market=await createMarket(page,'¿Llega al siguiente nivel?');await connectWallet(page);await changeFixture(s=>{s.pending=true;});
  const card=page.locator(`[data-market-id="${market.id}"]`);await card.getByRole('button',{name:'Apostar a Sí',exact:true}).click();
  await expect(card.getByText('Confirmación pendiente.',{exact:false})).toBeVisible({timeout:40000});expect((await readFixture()).broadcasts).toBe(1);
  await page.reload();await expect(page.getByRole('button',{name:'Reconectar wallet',exact:true})).toBeVisible();
  await card.getByRole('button',{name:'Apostar a Sí',exact:true}).click();await expect(card.getByRole('alert')).toContainText('transacción pendiente');expect((await readFixture()).broadcasts).toBe(1);
  await changeFixture(s=>{s.pending=false;});await page.getByRole('button',{name:'Mis apuestas',exact:true}).click();await page.getByRole('button',{name:'Revisar transacciones',exact:true}).click();await expect(page.locator('.byte-receipt')).toContainText('Confirmada');expect((await readFixture()).broadcasts).toBe(1);
});
test('partner access errors are visible and mobile layout remains usable',async({page})=>{
  await changeFixture(s=>{s.partnerError=403;});await page.setViewportSize({width:390,height:844});await page.goto('/byte');await page.getByRole('button',{name:'Operador',exact:true}).click();
  await page.getByLabel('Canal de Twitch',{exact:true}).fill('fixture_streamer');await page.getByLabel('Pregunta',{exact:true}).fill('¿Gana esta partida?');await page.getByLabel('Reglas de resolución',{exact:true}).fill('Se usa el marcador final de victoria en la próxima partida.');
  await page.getByRole('button',{name:'Crear mercado en devnet',exact:true}).click();await expect(page.getByRole('alert')).toContainText('partner');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'test-results/byte-mobile-partner-error.png',fullPage:true});
});
test('a non-devnet RPC is rejected before any wallet transaction is broadcast',async({page})=>{
 const market=await createMarket(page,'¿Bloquea una red incorrecta?');await connectWallet(page);await changeFixture(s=>{s.genesis='11111111111111111111111111111111';});
 const card=page.locator(`[data-market-id="${market.id}"]`);await card.getByRole('button',{name:'Apostar a Sí',exact:true}).click();await expect(card.getByRole('alert')).toContainText(/no corresponde a (Solana )?devnet/);expect((await readFixture()).broadcasts).toBe(0);
});

test('legacy Phantom provider can authenticate without the namespaced provider',async({page})=>{
 await phantomProvider(page);await page.addInitScript(()=>{const w=window as unknown as {phantom?:{solana:unknown};solana?:unknown};w.solana=w.phantom?.solana;delete w.phantom;});
 await page.goto('/byte');await page.getByRole('button',{name:'Conectar Phantom',exact:true}).click();await expect(page.getByText('Wallet conectada.',{exact:false})).toBeVisible();expect((await readFixture()).broadcasts).toBe(0);
});
test('HTTP named host explains the HTTPS requirement without attempting wallet authentication',async({page})=>{
 const authRequests:string[]=[];page.on('request',r=>{if(r.url().includes('/api/auth/')&&r.method()==='POST')authRequests.push(r.url());});
 await page.goto('/byte');await page.getByRole('button',{name:'Conectar Phantom',exact:true}).click();await expect(page.getByRole('alert')).toContainText('HTTPS');expect(authRequests).toEqual([]);expect((await readFixture()).broadcasts).toBe(0);
});

test('confirmed signed bets become an animated SOL refund in the web app only after chain settlement',async({page})=>{
 const market=await createMarket(page,'Reembolso personal en SOL');await connectWallet(page);
 const card=page.locator(`[data-market-id="${market.id}"]`);await card.getByLabel('Importe en SOL devnet').fill('0.03');await card.getByRole('button',{name:'Apostar a Sí',exact:true}).click();
 await expect.poll(async()=>(await readFixture()).broadcasts).toBe(1);await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('byteDevnetReceipts')??'[]')[0]?.status)).toBe('confirmed');
 await changeFixture(s=>{Object.assign(s.markets[0],{status:'invalid',winner:null,bettable:false,invalidReason:'Ronda anulada para reembolso'});});await page.getByRole('button',{name:'Actualizar mercados',exact:true}).click();await expect(card.locator('.resolution-net')).toHaveCount(0);
 await changeFixture(s=>{s.markets[0].chain.settled=true;});await page.getByRole('button',{name:'Actualizar mercados',exact:true}).click();await expect(card.getByLabel('Reembolso 0,03 SOL',{exact:true})).toBeVisible();await expect(card.locator('.resolution-count')).toHaveAttribute('data-complete','true');await expect(card.locator('.resolution-net')).toHaveText('0,03SOL');await expect(card).toContainText('Ganancia neta: 0 SOL');
 await expect(card.locator('.resolution-count')).toHaveCSS('animation-name', /count-arrival/);
});
