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
export const sol=(amount:number|string)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:9}).format(Number(amount)/1e9);
export type ByteSelection={amount:string;option:number};
export function ByteBetting({market:m,config,disabled=false,initial,onBet,onEdit,resolution=false,minimal=false,wallet,receipts=[]}:{market:DisplayByteMarket;config?:ByteConfig;disabled?:boolean;initial?:ByteSelection;onBet:(selection:ByteSelection)=>void;onEdit?:()=>void;resolution?:boolean;minimal?:boolean;wallet?:string;receipts?:BetReceipt[]}){
 const [amount,setAmount]=useState(initial?.amount??'0.01'),[selected,setSelected]=useState(initial?.option),[error,setError]=useState(''),[now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 const locale='en-US';
 const unit=m.currency==='sol'?'SOL':'BYTE units';
 const units=(value:number|string)=>m.currency==='sol'?new Intl.NumberFormat(locale,{maximumFractionDigits:9}).format(Number(value)/1e9):new Intl.NumberFormat(locale).format(Number(value));
 const open=m.status==='open'&&m.bettable&&now<m.closeMs;
 const change=(value:string)=>{setAmount(value);setError('');onEdit?.();};
 const choose=(option:number)=>{try{const value=solToLamports(amount);if(config&&(value>BigInt(config.sol.maxBet)||BigInt(m.total)+value>BigInt(config.sol.maxPool)))throw new Error('The bet exceeds the market limits.');setError('');setSelected(option);onBet({option,amount});}catch(e){const message=(e as Error).message;setError(message);}};
 // Byte refunds an empty winning pool even when Twitch has a valid winner.
 // Preserve that sporting result without presenting the refund as a win/payout.
 const sourceWinner=m.status==='invalid'&&m.invalidReason==='nobody bet on the outcome'&&m.notes?.twitch?.status==='RESOLVED'?m.notes.resolution?.winner:null;
 const refundedWinner=sourceWinner!=null&&!!m.options[sourceWinner]&&m.pools[sourceWinner]===0?sourceWinner:null;
 const refund=confirmedRefund(m,wallet,receipts);
 if(refund)return <section className="points-market byte-betting"><div className="topline">{'Round'} {new Date(m.openMs).toLocaleString(locale)}</div><SolRefund title={m.title} channel={m.notes?.channel??'partner'} refund={refund} winner={refundedWinner!==null?m.options[refundedWinner]:undefined}>
  <Notice tone="success">{'Refund completed on-chain.'}</Notice><a className="resolution-chain-link" href={`https://explorer.solana.com/address/${m.chain.market}?cluster=devnet`} target="_blank" rel="noopener noreferrer">{'View market on Solana devnet'} <ArrowUpRight size={14}/></a>
 </SolRefund></section>;
 if((resolution&&['resolved','invalid'].includes(m.status)))return <section className="points-market byte-betting"><div className="topline">{'Round'} {new Date(m.openMs).toLocaleString(locale)}</div><Resolution title={m.title} channel={m.notes?.channel??'partner'} outcomes={m.options.map((title,i)=>({id:String(i),title}))} winnerId={m.winner!==null?String(m.winner):refundedWinner!==null?String(refundedWinner):undefined} canceled={m.status==='invalid'&&refundedWinner===null} accountKnown={false} unavailableMessage={'Your payout amount is not available.'}>
  {refundedWinner!==null&&<Notice>{`Result confirmed on Twitch. SOL market voided: nobody bet on the winning option. ${m.chain.settled?'Refunds completed on-chain.':'Refunds pending from Byte.'}`}</Notice>}
  <Notice tone={m.chain.settled?'success':'info'}>{m.chain.settled?('Payouts or refunds completed on-chain.'):('Result recorded. Waiting for Byte to complete payouts.')}</Notice>
  <a className="resolution-chain-link" href={`https://explorer.solana.com/address/${m.chain.market}?cluster=devnet`} target="_blank" rel="noopener noreferrer">{'View market on Solana devnet'} <ArrowUpRight size={14}/></a>
 </Resolution></section>;
 return <section className="points-market byte-betting">
  <div className="points-market-head"><span className={`points-status ${open?'live':''}`}><span className="status-mark"/>{m.status==='invalid'?('Voided'):m.status==='resolved'?('Result confirmed'):open?('Bets open'):('Awaiting result')}</span><Badge variant="secondary">{m.currency==='sol'?'SOL devnet':'BYTE devnet'}</Badge></div>
  <div className="pool-summary"><div className="points-pool"><span>{'Community pool'}</span><strong>{units(m.total)} <small>{unit}</small></strong></div><div className="pool-people"><span>{m.bettors} {m.bettors===1?('participante'):('participantes')}</span></div></div>
  <div className="pool-split" role="img" aria-label={`Pool distribution: ${m.options.map((o,i)=>`${o} ${units(m.pools[i])} ${unit}`).join(', ')}`}>{m.options.map((o,i)=><span key={i} className={i%2===0?'share-primary':'share-secondary'} title={o} style={{width:`${m.total?m.pools[i]/m.total*100:0}%`}}/>)}</div>
  {open&&m.currency==='sol'&&<div className="stake-row"><label className="points-stake"><span>{'Your bet'}</span><span className="stake-input"><Input aria-label={'Amount in SOL devnet'} inputMode="decimal" value={amount} disabled={disabled} onChange={e=>change(e.target.value)}/><span>SOL</span></span></label><div className="points-quick">{['0.01','0.05','0.1'].map(v=><Button key={v} variant="ghost" size="sm" disabled={disabled} aria-pressed={amount===v} onClick={()=>change(v)}>{v}</Button>)}</div></div>}
  <div className="points-options">{m.options.map((label,i)=><div className={`points-option ${i%2===0?'side-first':'side-second'}`} key={i} data-selected={selected===i}><div className="option-heading"><strong>{label}</strong><span>{m.total?`${new Intl.NumberFormat(locale,{maximumFractionDigits:1}).format(m.pools[i]/m.total*100)}%`:'—'}</span></div><p>{units(m.pools[i])} {unit} {'in the pool'}</p>{m.winner===i&&<span className="points-winner"><Check size={15}/>{'Winning result'}</span>}{open&&m.currency==='sol'&&<Button className="points-bet" tone={i%2===0?'positive':'negative'} aria-pressed={selected===i} disabled={disabled||!config?.enabled} onClick={()=>choose(i)}>{`Bet on ${label}`}<ArrowUpRight size={15}/></Button>}</div>)}</div>
  {open&&!minimal&&<p className="points-rule">You confirm with your wallet on Solana devnet. Share of the pool, not probability.</p>}
  {error&&<Notice tone="error">{error}</Notice>}
  {m.currency!=='sol'&&<Notice>{'This market uses BYTE. Bets in this app are available in SOL devnet.'}</Notice>}
  {m.status!=='open'&&<Notice tone={m.chain.settled?'success':'info'}>{m.chain.settled?('Payouts or refunds completed on-chain.'):('Result recorded. Waiting for Byte to complete payouts.')}</Notice>}
 </section>;
}
// Twitch data stays separate from real markets and never enters the wallet flow.
export function TwitchMarketPreview({item}:{item:TwitchPreview}){
 const p=item.prediction,[now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 const closed=p.status!=='ACTIVE'||!!p.lockedAt||now>=closesAt(p),remaining=Math.max(0,Math.ceil((closesAt(p)-now)/1000));
 const hasPoints=p.outcomes.every(o=>o.totalPoints!=null),total=p.outcomes.reduce((sum,o)=>sum+(o.totalPoints??0),0),locale='en-US',number=(n:number)=>new Intl.NumberFormat(locale).format(n);
 const winner=p.outcomes.find(o=>o.id===p.winningOutcomeId);
 if(p.status==='CANCELED'||(p.status==='RESOLVED'&&winner))return <section className="points-market byte-betting byte-preview" aria-label={'Twitch result without a Solana market'}>
  <div className="topline">{'Round'} {new Date(p.createdAt).toLocaleString(locale)}</div>
  <Resolution title={p.title} channel={p.channel} outcomes={p.outcomes} winnerId={winner?.id} canceled={p.status==='CANCELED'}>
   <Notice>{p.status==='CANCELED'?('Twitch canceled this round.'):('Result confirmed on Twitch.')} {'This round had no market or SOL bets.'}</Notice>
  </Resolution>
 </section>;
 return <section className="points-market byte-betting byte-preview" aria-label={'Twitch prediction without a Solana market'}>
  <div className="topline market-heading"><span>@{p.channel} · Twitch</span><span>{closed?('Prediction closed'):`${Math.floor(remaining/60)}:${String(remaining%60).padStart(2,'0')}`}</span></div>
  <h3 className="market-question">{p.title}</h3>
  <div className="points-market-head"><span className="points-status"><span className="status-mark"/>{closed?('Waiting for the Twitch result'):('Waiting for market')}</span><Badge variant="secondary">{'Preview · Twitch'}</Badge></div>
  <div className="pool-summary"><div className="points-pool"><span>{'Twitch channel points'}</span><strong>{hasPoints?number(total):'—'} <small>{'points'}</small></strong></div></div>
  <div className="pool-split" role="img" aria-label={'Twitch points distribution'}>{p.outcomes.map((o,i)=><span key={o.id} className={i%2===0?'share-primary':'share-secondary'} style={{width:`${hasPoints&&total?(o.totalPoints??0)/total*100:0}%`}}/>)}</div>
  <div className="points-options">{p.outcomes.map((o,i)=><div key={o.id} className={`points-option ${i%2===0?'side-first':'side-second'}`}><div className="option-heading"><strong>{o.title}</strong><span>{hasPoints&&total?`${Math.round((o.totalPoints??0)/total*100)}%`:'—'}</span></div><p>{o.totalPoints==null?('Points unavailable'):`${number(o.totalPoints)} Twitch points`}</p>{p.winningOutcomeId===o.id&&<span className="points-winner"><Check size={15}/>{'Winning result'}</span>}<Button className="points-bet" tone={i%2===0?'positive':'negative'} disabled>{`Bet on ${o.title}`}<ArrowUpRight size={15}/></Button></div>)}</div>
  <Notice>{closed?('Bets closed. Waiting for Twitch to confirm the result; this round had no Solana market.'):('Byte hit its limit. We show the prediction and retry creating the market automatically. SOL bets open once the Solana market exists.')}</Notice>
 </section>;
}
