import {useState} from 'react';
import {ArrowUpRight,Check,Loader2,Coins} from 'lucide-react';
import {Button} from './components/button.js';
import {Input} from './components/input.js';
import {PointsResolution} from './points-resolution.js';
import {Badge} from './components/badge.js';
import {number} from './account-client.js';
import type {SampleMarket as Market,SampleAccount as Account} from './sample-types.js';
type Form={amount:number|string;busy:boolean;message:string;failed:boolean};
type Action={type:'render'}|{type:'bet'|'claim';market:Market;form:Form;outcomeId?:string;amount?:number};
export function Betting({market,account,form,onAction}:{market:Market;account?:Account;form:Form;onAction:(a:Action)=>unknown}){
  const [amount,setAmount]=useState(String(form.amount));
  const own=(account?.bets??[]).filter(b=>b.marketKey===market.key);
  const pending=own.filter(b=>!b.claimed).reduce((n,b)=>n+b.payout,0);
  const stake=own.reduce((n,b)=>n+b.amount,0);
  const status={open:market.canBet?'Bets open':market.sourceFresh?'Bets closed':'Waiting for Twitch confirmation',locked:market.source==='plot'?'Waiting for the streamer to confirm':'Waiting for the Twitch result',resolved:'Result confirmed',void:'Refund available'};
  const change=(value:string)=>{setAmount(value);form.amount=value;};
  const bet=(outcomeId:string)=>{const value=Number(form.amount);if(!Number.isSafeInteger(value)||value<1||value>(account?.balance??0)){form.message='Enter a whole amount within your balance.';form.failed=true;onAction({type:'render'});return;}void onAction({type:'bet',market,form,outcomeId,amount:value});};
  if(['resolved','void'].includes(market.phase))return <PointsResolution key={`${market.key}:${market.phase}`} market={market} account={account} busy={form.busy} message={form.message} failed={form.failed} onClaim={()=>onAction({type:'claim',market,form})}/>;
  return <>
    <div className="points-market-head"><span className={`points-status ${market.canBet?'live':''}`}><span className="status-mark"/>{status[market.phase]}</span><Badge variant="secondary">{market.demo?('Sample'):('Internal points')}</Badge></div>
    <div className="pool-summary"><div className="points-pool"><span>{'Community pool'}</span><strong>{number(market.totalPoints)} <small>pts</small></strong></div><div className="pool-people"><span>{number(market.participants)} {market.participants===1?('jugador'):('jugadores')}</span><span>{number(market.totalBets)} {market.totalBets===1?('bet'):('bets')}</span></div></div>
    <div className="pool-split" role="img" aria-label={`Internal points distribution: ${market.outcomes.map(o=>`${o.title} ${number(o.points)}`).join(', ')}`}>
      {market.outcomes.map((o,i)=><span key={o.id} className={i===0?'share-primary':'share-secondary'} style={{width:`${o.share}%`}}/>)}
    </div>
    {market.canBet&&<div className="stake-row"><label className="points-stake"><span>{'Your bet'}</span><span className="stake-input"><Coins size={16}/><Input type="number" inputMode="numeric" min={1} max={account?.balance??0} step={1} aria-label={'Points to bet'} value={amount} disabled={form.busy} onInput={e=>change(e.currentTarget.value)} onChange={e=>change(e.currentTarget.value)}/><span>pts</span></span></label><div className="points-quick">{[100,250,500,1000].map(value=><Button key={value} variant="ghost" size="sm" type="button" aria-pressed={Number(amount)===value} disabled={form.busy||!account||account.balance<value} onClick={()=>change(String(value))}>{number(value)}</Button>)}</div></div>}
    <div className="points-options">{market.outcomes.map((o,i)=>{
      const my=own.filter(b=>b.outcomeId===o.id).reduce((n,b)=>n+b.amount,0);
      return <div key={o.id} className={`points-option ${i===0?'side-first':'side-second'}`}>
        <div className="points-option-title"><strong>{o.title}</strong><span>{market.totalPoints?`${new Intl.NumberFormat('en-US',{maximumFractionDigits:1}).format(o.share)}%`:('No bets')}</span></div>
        <p>{number(o.points)} pts <span>· {number(o.bets)} {o.bets===1?('bet'):('bets')}</span></p>
        {my>0&&<p className="points-own">{`Apostaste ${number(my)} pts`}</p>}
        {market.winnerId===o.id&&<strong className="points-winner"><Check size={14}/> {'Winning result'}</strong>}
        {market.canBet&&<Button type="button" variant="default" tone={i===0?'positive':'negative'} className="points-bet" disabled={form.busy||!account||account.balance<1} onClick={()=>bet(o.id)}>{`Bet on ${o.title}`}<ArrowUpRight size={14}/></Button>}
      </div>;
    })}</div>

    {stake>0&&<p className="points-position">{'Your position'} <strong>{number(stake)} pts</strong>{own.every(b=>b.claimed)&&<span>{' · claimed'}</span>}</p>}
    {pending>0&&<Button type="button" className="points-claim" disabled={form.busy} onClick={()=>void onAction({type:'claim',market,form})}>{market.phase==='void'?('Recover'):('Claim')} {number(pending)} pts<ArrowUpRight size={16}/></Button>}
    {market.phase==='resolved'&&stake>0&&!own.some(b=>b.payout)&&<p className="points-position">{'Your pick did not win. No points to claim.'}</p>}
    {market.reason&&<p className="points-rule">{market.reason}</p>}
    {(form.busy||form.message)&&<p role="status" className={`points-message ${form.failed?'error':''}`}>{form.busy?<><Loader2 size={14} className="animate-spin"/> {'Saving…'}</>:form.message}</p>}

  </>;
}
