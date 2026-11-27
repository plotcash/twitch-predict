import React, { useEffect, useMemo, useState } from 'react';
import { TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { Buffer } from 'buffer';
import { PublicKey } from '@solana/web3.js';
import { allowLocalGateway } from '../lib/config';
import { Action, Copy, Notice, Title, styles } from './ui';
import { usePlot } from '../lib/state';
import { walletProvider } from '../lib/wallet';
import { PlotSessionClient } from '../lib/plot-session-client';
import { PlotAccountClient, plotTransport, type PlotAccount } from '../lib/plot-account-client';
import { PlotHttpReadClient, type PlotReadMarket } from '../lib/plot-read-client';
import { PlotHttpIntentApi, PlotIntentController, type IntentState } from '../lib/plot-intent-client';
import { PlotWalletSigner } from '../lib/plot-transaction-signer';
import { plotEstimate } from '../lib/plot-estimate';
import { accountFinalized, claimAvailable, predictionAvailable } from '../lib/plot-action-guards';

function signingPolicy() {
 const program=process.env.EXPO_PUBLIC_PLOT_PROGRAM_ID, mint=process.env.EXPO_PUBLIC_PLOT_MINT;
 const network=process.env.EXPO_PUBLIC_PLOT_NETWORK;
 if (!(network === 'devnet' || (network === 'localnet' && allowLocalGateway)) || !program || !mint) throw new Error('Configurá el programa y mint PLOT de prueba antes de iniciar sesión.');
 return { program:new PublicKey(program),mint:new PublicKey(mint) };
}
const secure = { getItem:SecureStore.getItemAsync, setItem:SecureStore.setItemAsync, deleteItem:SecureStore.deleteItemAsync };
type Runtime = { wallet:string; account:PlotAccountClient; markets:PlotHttpReadClient; intents:PlotIntentController };
export function PlotReal() {
 const {base,kind}=usePlot();
 const wallet = useMemo(()=>walletProvider(kind),[kind]);
 const [runtime,setRuntime]=useState<Runtime|null>(null), [account,setAccount]=useState<PlotAccount|null>(null), [markets,setMarkets]=useState<PlotReadMarket[]>([]), [intent,setIntent]=useState<IntentState|null>(null), [busy,setBusy]=useState(false), [message,setMessage]=useState(''), [selected,setSelected]=useState<Record<string,string>>({}), [amount,setAmount]=useState('600');
 useEffect(()=>{setRuntime(null);setAccount(null);setMarkets([]);setIntent(null);},[base,kind]);
 async function refresh(r:Runtime){const [a,m,i]=await Promise.all([r.account.read(),r.markets.markets(),r.intents.state()]);setAccount(a);setMarkets(m);setIntent(i);}
 async function run(work:()=>Promise<void>){setBusy(true);setMessage('');try{await work();}catch(e){setMessage(e instanceof Error?e.message:'No se pudo completar la solicitud.');if(runtime)try{await refresh(runtime);}catch{/* Keep the original error and persisted state. */}}finally{setBusy(false);}}
 async function login(){if(!base)throw new Error('Configurá el servidor en Conexión.');const session=new PlotSessionClient(base,wallet,secure);const {wallet:address}=await session.login();const transport=plotTransport(base,()=>session.token(address));const scope=Buffer.from(`${base}|${address}`).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');const r:Runtime={wallet:address,account:new PlotAccountClient(transport,address),markets:new PlotHttpReadClient(base),intents:new PlotIntentController(AsyncStorage,new PlotHttpIntentApi(transport),{sign:(tx,expected,request)=>new PlotWalletSigner(wallet,signingPolicy()).sign(tx,expected,request)},scope)};setRuntime(r);await refresh(r);}
 let signingConfigured=true;try{signingPolicy();}catch{signingConfigured=false;}
 const pending=!!intent&&!['confirmed','failed','expired_absent'].includes(intent.stage);
 const confirmed=accountFinalized(account);
 async function preparePrediction(m:PlotReadMarket){signingPolicy();if(!runtime||!account||!predictionAvailable(account,m))throw new Error('Mercado aún no confirmado.');const option=m.options.find(o=>o.id===selected[m.id]);if(!option||option.optionIndex===null)throw new Error('Elegí una opción confirmada.');const position=account.positions.find(p=>p.marketId===m.id);if(position&&position.optionId!==option.id)throw new Error('Ya elegiste otra opción.');if(!/^[1-9]\d*$/.test(amount)||BigInt(amount)>BigInt(account.balance!))throw new Error('Monto inválido o saldo insuficiente.');await runtime.intents.start(Crypto.randomUUID(),{wallet:runtime.wallet,operation:'place_prediction',parameters:{marketIdentity:m.marketIdentity,option:option.optionIndex,amount,sequence:position?.sequence??'0'}});await refresh(runtime);}
 async function prepareClaim(m:PlotReadMarket){signingPolicy();if(!runtime||!account||!confirmed)throw new Error('Cuenta aún no confirmada.');const p=account.positions.find(x=>x.marketId===m.id);if(!p||!claimAvailable(account,m))throw new Error('No hay cobro confirmado.');await runtime.intents.start(Crypto.randomUUID(),{wallet:runtime.wallet,operation:'claim',parameters:{marketIdentity:m.marketIdentity}});await refresh(runtime);}
 return <>
  <Title>PLOT on-chain</Title>{!signingConfigured&&<Notice>Falta configurar el programa y la mint de prueba; la firma está deshabilitada.</Notice>}<Notice>Red Devnet. Las operaciones on-chain requieren una firma y confirmación del servidor. PLOT no es saldo retirable ni Byte.</Notice>
  {!runtime?<Action title="Iniciar sesión con wallet" disabled={busy} onPress={()=>{void run(login);}}/>:<>
   <Copy>Wallet: {runtime.wallet.slice(0,6)}…{runtime.wallet.slice(-6)}</Copy>
   <Action title="Actualizar cuenta y mercados" secondary disabled={busy} onPress={()=>{void run(()=>refresh(runtime));}}/>
   <Copy style={styles.section}>Saldo PLOT: {confirmed?`${account!.balance} PLOT`:'confirmando'}</Copy>
   {pending&&<View style={styles.panel}><Copy style={styles.section}>Operación pendiente</Copy><Copy>{['preparing','prepared'].includes(intent!.stage)?'Esperando preparación o firma.':'Envío pendiente; no se enviará de nuevo automáticamente.'}</Copy>
    {['preparing','prepared'].includes(intent!.stage)?<Action title={intent!.stage==='preparing'?'Recuperar preparación':'Firmar predicción o cobro'} disabled={busy||(intent!.stage==='prepared'&&!signingConfigured)} onPress={()=>{void run(async()=>{if(intent!.stage==='preparing')await runtime.intents.resumePreparation();else await runtime.intents.signAndSubmit();await refresh(runtime);});}}/>:<Action title="Revisar operación" disabled={busy} onPress={()=>{void run(async()=>{await runtime.intents.reconcile();await refresh(runtime);});}}/>}
   </View>}
   {intent&&!pending&&<Copy>Última operación: {intent.stage==='confirmed'?'confirmada':intent.stage==='expired_absent'?'vencida sin envío':'fallida'}</Copy>}
   <Title>Mercados</Title>{markets.length===0&&<Copy>No hay mercados disponibles.</Copy>}
   {markets.map(m=>{const position=account?.positions.find(p=>p.marketId===m.id), open=predictionAvailable(account,m), estimate=selected[m.id]?plotEstimate(m,selected[m.id],amount,position?.optionId===selected[m.id]?position.stake:'0'):null;return <View key={m.id} style={styles.panel}>
    <Copy style={styles.section}>{m.title??'Mercado sin título confirmado'}</Copy><Copy>Solana: {m.chainStatus??'confirmando'} · Twitch: {m.twitchStatus}</Copy>{m.winnerId&&<Copy>Resultado Twitch: ganó {m.options.find(o=>o.id===m.winnerId)?.label??m.winnerId}; perdió {m.options.filter(o=>o.id!==m.winnerId).map(o=>o.label??o.id).join(', ')}</Copy>}
    {m.options.map(o=><Action key={o.id} title={`${o.label??o.id}${selected[m.id]===o.id?' · elegida':''}`} secondary={selected[m.id]!==o.id} disabled={!open||busy||pending} onPress={()=>setSelected({...selected,[m.id]:o.id})}/>)}
    {open&&<><Copy>Monto en PLOT</Copy><TextInput accessibilityLabel={`Monto PLOT ${m.id}`} keyboardType="number-pad" value={amount} onChangeText={setAmount} style={styles.input}/><Copy>{estimate?`Cobro total estimado: ${estimate.payout} PLOT · Neto estimado: ${estimate.net} PLOT`:'Estimación no disponible hasta confirmar opción, monto y comisiones.'}</Copy><Action title="Preparar predicción" disabled={busy||pending||!signingConfigured||!selected[m.id]} onPress={()=>{void run(()=>preparePrediction(m));}}/></>}
    {position&&<><Copy>Tu opción: {m.options.find(o=>o.id===position.optionId)?.label??position.optionId} · Apuesta: {position.stake} PLOT</Copy><Copy>{!confirmed||m.chainStatus!==position.chainStatus||position.payout===null?'Cobro y neto: confirmando':`Cobro total: ${position.payout} PLOT · Neto: ${(BigInt(position.payout)-BigInt(position.stake)).toString()} PLOT`}</Copy><Copy>Comisión streamer: {m.streamerFee===null?'confirmando':`${m.streamerFee} PLOT`} · Tesorería: {m.treasuryFee===null?'confirmando':`${m.treasuryFee} PLOT`}</Copy><Action title={position.claimed?'Cobrado':'Preparar cobro'} disabled={busy||pending||!signingConfigured||!claimAvailable(account,m)} onPress={()=>{void run(()=>prepareClaim(m));}}/></>}
   </View>;})}
  </>}
  {!!message&&<Notice error>{message}</Notice>}
 </>;
}
