import {useEffect,useState} from 'react';
import {ArrowUpRight,Check} from 'lucide-react';
import {confirmedRefund} from '../byte-refund.js';
import type {BetReceipt} from '../byte-bet-core.js';
import {SolRefund} from './components/sol-refund.js';
import {Resolution} from './components/resolution.js';
import {Button} from './components/button.js';
import {Input} from './components/input.js';
import {Badge} from './components/badge.js';
import {Notice} from './components/plot.js';
import {closesAt} from '../prediction.js';
import type {TwitchPreview} from '../twitch-preview.js';
import {solToLamports,type ByteConfig,type DisplayByteMarket} from '../byte-model.js';
export const sol=(amount:number|string)=>new Intl.NumberFormat('es-AR',{maximumFractionDigits:9}).format(Number(amount)/1e9);
export type ByteSelection={amount:string;option:number};
export function ByteBetting({market:m,config,disabled=false,initial,onBet,onEdit,resolution=false,minimal=false,wallet,receipts=[]}:{market:DisplayByteMarket;config?:ByteConfig;disabled?:boolean;initial?:ByteSelection;onBet:(selection:ByteSelection)=>void;onEdit?:()=>void;resolution?:boolean;minimal?:boolean;wallet?:string;receipts?:BetReceipt[]}){
 const [amount,setAmount]=useState(initial?.amount??'0.01'),[selected,setSelected]=useState(initial?.option),[error,setError]=useState(''),[now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 const locale='es-AR';
 const unit=m.currency==='sol'?'SOL':'unidades BYTE';
 const units=(value:number|string)=>m.currency==='sol'?new Intl.NumberFormat(locale,{maximumFractionDigits:9}).format(Number(value)/1e9):new Intl.NumberFormat(locale).format(Number(value));
 const open=m.status==='open'&&m.bettable&&now<m.closeMs;
 const change=(value:string)=>{setAmount(value);setError('');onEdit?.();};
 const choose=(option:number)=>{try{const value=solToLamports(amount);if(config&&(value>BigInt(config.sol.maxBet)||BigInt(m.total)+value>BigInt(config.sol.maxPool)))throw new Error('La apuesta supera los límites del mercado.');setError('');setSelected(option);onBet({option,amount});}catch(e){const message=(e as Error).message;setError(message);}};
 // Byte refunds an empty winning pool even when Twitch has a valid winner.
 // Preserve that sporting result without presenting the refund as a win/payout.
 const sourceWinner=m.status==='invalid'&&m.invalidReason==='nobody bet on the outcome'&&m.notes?.twitch?.status==='RESOLVED'?m.notes.resolution?.winner:null;
 const refundedWinner=sourceWinner!=null&&!!m.options[sourceWinner]&&m.pools[sourceWinner]===0?sourceWinner:null;
 const refund=confirmedRefund(m,wallet,receipts);
 if(refund)return <section className="points-market byte-betting"><div className="topline">{'Ronda'} {new Date(m.openMs).toLocaleString(locale)}</div><SolRefund title={m.title} channel={m.notes?.channel??'partner'} refund={refund} winner={refundedWinner!==null?m.options[refundedWinner]:undefined}>
  <Notice tone="success">{'Reembolso completado en cadena.'}</Notice><a className="resolution-chain-link" href={`https://explorer.solana.com/address/${m.chain.market}?cluster=devnet`} target="_blank" rel="noopener noreferrer">{'Ver mercado en Solana devnet'} <ArrowUpRight size={14}/></a>
 </SolRefund></section>;
 if((resolution&&['resolved','invalid'].includes(m.status)))return <section className="points-market byte-betting"><div className="topline">{'Ronda'} {new Date(m.openMs).toLocaleString(locale)}</div><Resolution title={m.title} channel={m.notes?.channel??'partner'} outcomes={m.options.map((title,i)=>({id:String(i),title}))} winnerId={m.winner!==null?String(m.winner):refundedWinner!==null?String(refundedWinner):undefined} canceled={m.status==='invalid'&&refundedWinner===null} accountKnown={false} unavailableMessage={'El importe de tu cobro no está disponible.'}>
  {refundedWinner!==null&&<Notice>{`Resultado confirmado en Twitch. Mercado SOL anulado: no hubo apuestas a la opción ganadora. ${m.chain.settled?'Reembolsos completados en cadena.':'Reembolsos pendientes de Byte.'}`}</Notice>}
  <Notice tone={m.chain.settled?'success':'info'}>{m.chain.settled?('Pagos o reembolsos completados en cadena.'):('Resultado registrado. Esperando que byte complete los pagos.')}</Notice>
  <a className="resolution-chain-link" href={`https://explorer.solana.com/address/${m.chain.market}?cluster=devnet`} target="_blank" rel="noopener noreferrer">{'Ver mercado en Solana devnet'} <ArrowUpRight size={14}/></a>
 </Resolution></section>;
 return <section className="points-market byte-betting">
  <div className="points-market-head"><span className={`points-status ${open?'live':''}`}><span className="status-mark"/>{m.status==='invalid'?('Anulado'):m.status==='resolved'?('Resultado confirmado'):open?('Apuestas abiertas'):('Esperando resultado')}</span><Badge variant="secondary">{m.currency==='sol'?'SOL devnet':'BYTE devnet'}</Badge></div>
  <div className="pool-summary"><div className="points-pool"><span>{'Pozo de la comunidad'}</span><strong>{units(m.total)} <small>{unit}</small></strong></div><div className="pool-people"><span>{m.bettors} {m.bettors===1?('participante'):('participantes')}</span></div></div>
  <div className="pool-split" role="img" aria-label={`Distribución del pozo: ${m.options.map((o,i)=>`${o} ${units(m.pools[i])} ${unit}`).join(', ')}`}>{m.options.map((o,i)=><span key={i} className={i%2===0?'share-primary':'share-secondary'} title={o} style={{width:`${m.total?m.pools[i]/m.total*100:0}%`}}/>)}</div>
  {open&&m.currency==='sol'&&<div className="stake-row"><label className="points-stake"><span>{'Tu apuesta'}</span><span className="stake-input"><Input aria-label={'Importe en SOL devnet'} inputMode="decimal" value={amount} disabled={disabled} onChange={e=>change(e.target.value)}/><span>SOL</span></span></label><div className="points-quick">{['0.01','0.05','0.1'].map(v=><Button key={v} variant="ghost" size="sm" disabled={disabled} aria-pressed={amount===v} onClick={()=>change(v)}>{v}</Button>)}</div></div>}
  <div className="points-options">{m.options.map((label,i)=><div className={`points-option ${i%2===0?'side-first':'side-second'}`} key={i} data-selected={selected===i}><div className="option-heading"><strong>{label}</strong><span>{m.total?`${new Intl.NumberFormat(locale,{maximumFractionDigits:1}).format(m.pools[i]/m.total*100)}%`:'—'}</span></div><p>{units(m.pools[i])} {unit} {'en el pozo'}</p>{m.winner===i&&<span className="points-winner"><Check size={15}/>{'Resultado ganador'}</span>}{open&&m.currency==='sol'&&<Button className="points-bet" tone={i%2===0?'positive':'negative'} aria-pressed={selected===i} disabled={disabled||!config?.enabled} onClick={()=>choose(i)}>{`Apostar a ${label}`}<ArrowUpRight size={15}/></Button>}</div>)}</div>
  {open&&!minimal&&<p className="points-rule">Confirmás con tu wallet en Solana devnet. Porcentaje del pozo, no probabilidad.</p>}
  {error&&<Notice tone="error">{error}</Notice>}
  {m.currency!=='sol'&&<Notice>{'Este mercado usa BYTE. Las apuestas de esta aplicación están disponibles en SOL devnet.'}</Notice>}
  {m.status!=='open'&&<Notice tone={m.chain.settled?'success':'info'}>{m.chain.settled?('Pagos o reembolsos completados en cadena.'):('Resultado registrado. Esperando que byte complete los pagos.')}</Notice>}
 </section>;
}
// Twitch data stays separate from real markets and never enters the wallet flow.
export function TwitchMarketPreview({item}:{item:TwitchPreview}){
 const p=item.prediction,[now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 const closed=p.status!=='ACTIVE'||!!p.lockedAt||now>=closesAt(p),remaining=Math.max(0,Math.ceil((closesAt(p)-now)/1000));
 const hasPoints=p.outcomes.every(o=>o.totalPoints!=null),total=p.outcomes.reduce((sum,o)=>sum+(o.totalPoints??0),0),locale='es-AR',number=(n:number)=>new Intl.NumberFormat(locale).format(n);
 const winner=p.outcomes.find(o=>o.id===p.winningOutcomeId);
 if(p.status==='CANCELED'||(p.status==='RESOLVED'&&winner))return <section className="points-market byte-betting byte-preview" aria-label={'Resultado de Twitch sin mercado en Solana'}>
  <div className="topline">{'Ronda'} {new Date(p.createdAt).toLocaleString(locale)}</div>
  <Resolution title={p.title} channel={p.channel} outcomes={p.outcomes} winnerId={winner?.id} canceled={p.status==='CANCELED'}>
   <Notice>{p.status==='CANCELED'?('Twitch canceló esta ronda.'):('Resultado confirmado en Twitch.')} {'Esta ronda no tuvo mercado ni apuestas en SOL.'}</Notice>
  </Resolution>
 </section>;
 return <section className="points-market byte-betting byte-preview" aria-label={'Predicción de Twitch sin mercado en Solana'}>
  <div className="topline market-heading"><span>@{p.channel} · Twitch</span><span>{closed?('Predicción cerrada'):`${Math.floor(remaining/60)}:${String(remaining%60).padStart(2,'0')}`}</span></div>
  <h3 className="market-question">{p.title}</h3>
  <div className="points-market-head"><span className="points-status"><span className="status-mark"/>{closed?('Esperando resultado de Twitch'):('Esperando mercado')}</span><Badge variant="secondary">{'Vista previa · Twitch'}</Badge></div>
  <div className="pool-summary"><div className="points-pool"><span>{'Puntos del canal en Twitch'}</span><strong>{hasPoints?number(total):'—'} <small>{'puntos'}</small></strong></div></div>
  <div className="pool-split" role="img" aria-label={'Distribución de puntos de Twitch'}>{p.outcomes.map((o,i)=><span key={o.id} className={i%2===0?'share-primary':'share-secondary'} style={{width:`${hasPoints&&total?(o.totalPoints??0)/total*100:0}%`}}/>)}</div>
  <div className="points-options">{p.outcomes.map((o,i)=><div key={o.id} className={`points-option ${i%2===0?'side-first':'side-second'}`}><div className="option-heading"><strong>{o.title}</strong><span>{hasPoints&&total?`${Math.round((o.totalPoints??0)/total*100)}%`:'—'}</span></div><p>{o.totalPoints==null?('Puntos no disponibles'):`${number(o.totalPoints)} puntos de Twitch`}</p>{p.winningOutcomeId===o.id&&<span className="points-winner"><Check size={15}/>{'Resultado ganador'}</span>}<Button className="points-bet" tone={i%2===0?'positive':'negative'} disabled>{`Apostar a ${o.title}`}<ArrowUpRight size={15}/></Button></div>)}</div>
  <Notice>{closed?('Apuestas cerradas. Esperando que Twitch confirme el resultado; esta ronda no tuvo mercado en Solana.'):('Byte alcanzó su límite. Mostramos la predicción y reintentamos crear el mercado automáticamente. Las apuestas en SOL estarán disponibles cuando exista el mercado en Solana.')}</Notice>
 </section>;
}
