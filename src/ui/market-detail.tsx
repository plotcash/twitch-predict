import type {ReactNode} from 'react';
import {ArrowLeft,ArrowUpRight,Check} from 'lucide-react';
import {OutcomeFrame} from './vendor/corsair/outcome-frame.js';
import {Button} from './components/button.js';
import {number} from './account-client.js';
import {PointsResolution} from './points-resolution.js';
import type {AppMarket,AppAccount} from './mobile-app-data.js';

export const detailLayouts=[
 {id:'direct',name:'The play',description:'Pick first. Two large sides, distribution and your position.'},
 {id:'pool',name:'The pool',description:'Compare first. Points and bets per side, with the total up front.'},
 {id:'context',name:'The context',description:'Understand first. Source, timing and status before picking.'},
] as const;
export type DetailLayout=typeof detailLayouts[number]['id']|'hybrid';
export const isDetailLayout=(value:string|null):value is DetailLayout=>value==='hybrid'||detailLayouts.some(layout=>layout.id===value);
const date=(value:string|undefined)=>{const parsed=value?new Date(value):undefined;return parsed&&!Number.isNaN(parsed.getTime())?new Intl.DateTimeFormat('en-US',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}).format(parsed):'No data';};
export function MarketDetail({market,layout,account,receipt,onBack,onChoose}:{market:AppMarket;layout:DetailLayout;account?:AppAccount;receipt?:ReactNode;onBack:()=>void;onChoose:(outcome:string)=>void}){
 const total=market.outcomes.reduce((sum,outcome)=>sum+outcome.points,0);
 const share=(points:number)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:1}).format(total?points/total*100:0);
 const bets=account?.bets.filter(bet=>bet.marketKey===market.key)??[];
 const ended=market.phase==='resolved'||market.phase==='void';
 const status=market.phase==='resolved'?'Resolved':market.phase==='void'?'Canceled':market.canBet?'Open':'Closed';
 const close=new Date(new Date(market.prediction.createdAt).getTime()+market.prediction.predictionWindowSeconds*1000);
 const split=<div className="phone-pool-split detail-split" role="img" aria-label={total?`Points distribution: ${market.outcomes.map(outcome=>`${outcome.title} ${share(outcome.points)}%`).join(', ')}`:'No bets'} data-empty={!total?'true':undefined}>{market.outcomes.map((outcome,index)=><span key={outcome.id} className={`phone-pool-share ${index===0?'phone-pool-first':'phone-pool-second'}`} style={{width:`${total?outcome.points/total*100:0}%`}}/>)}</div>;
 const duel=<div className="detail-duel">{market.outcomes.map((outcome,index)=><OutcomeFrame key={outcome.id} data-side={index===0?'first':'second'} data-chosen={bets.some(b=>b.outcomeId===outcome.id)?'true':undefined}><span>{outcome.title}</span><strong>{share(outcome.points)}<small>%</small></strong><span>{number(outcome.points)} pts</span>{bets.some(b=>b.outcomeId===outcome.id)&&<small className="detail-chosen"><Check size={13}/>Your pick</small>}</OutcomeFrame>)}</div>;
 const context=<dl className="detail-timeline"><div><dt>Source</dt><dd>{market.demo?'Sample market':'Twitch prediction'}</dd></div><div><dt>Opened</dt><dd>{date(market.prediction.createdAt)}</dd></div><div><dt>Scheduled bet close</dt><dd>{Number.isNaN(close.getTime())?'No data':date(close.toISOString())}</dd></div><div><dt>Last checked</dt><dd>{date(market.sourceCheckedAt)}</dd></div>{market.settlement&&<div><dt>Resolution</dt><dd>{date(market.settlement.at)}</dd></div>}{market.reason&&<div><dt>Reason</dt><dd>{market.reason}</dd></div>}</dl>;
 if(ended)return <section className={`market-detail detail-${layout}`} aria-label="Market details" data-layout={layout}>
  <div className="detail-back-row"><button className="detail-back" onClick={onBack}><ArrowLeft size={18}/>Back</button><span className="phone-status">{status}</span></div>
  <div className="detail-scroll" tabIndex={0} aria-label="Market information">
   {bets.length&&receipt?receipt:<PointsResolution market={market} account={account}/>}
   <details className="detail-more"><summary>Source and timing</summary>{context}</details>
  </div>
 </section>;
 return <section className={`market-detail detail-${layout}`} aria-label="Market details" data-layout={layout}>
  <div className="detail-back-row"><button className="detail-back" onClick={onBack}><ArrowLeft size={18}/>Back</button><span className="phone-status">{status}</span></div>
  <div className="detail-scroll" tabIndex={0} aria-label="Market information">
   <header className="detail-heading"><span className="phone-channel">@{market.prediction.channel}</span><h2>{market.prediction.title}</h2></header>
   {layout==='direct'&&<>{duel}{split}<p className="detail-summary">{number(total)} pts en juego <span>· {number(market.participants)} personas</span></p></>}
   {(layout==='pool'||layout==='hybrid')&&<>{layout==='hybrid'?<div className="detail-pool-overview"><div className="detail-pool-total"><span>Total pool</span><strong>{number(total)} <small>pts</small></strong><span>{number(market.totalBets)} apuestas</span></div><div className="detail-people"><span>People</span><strong>{number(market.participants)}</strong></div></div>:<div className="detail-pool-total"><span>Total pool</span><strong>{number(total)} <small>pts</small></strong><span>{number(market.participants)} people · {number(market.totalBets)} apuestas</span></div>}{layout==='hybrid'?<>{duel}{split}</>:<>{split}<div className="detail-pool-rows">{market.outcomes.map((outcome,index)=><div key={outcome.id} className="detail-pool-row" data-side={index===0?'first':'second'}><div><strong>{outcome.title}</strong><span>{number(outcome.bets)} apuestas</span></div><div><strong>{number(outcome.points)} pts</strong><span>{share(outcome.points)}% of pool</span></div></div>)}</div></>}<p className="detail-note">Percentages show points staked, not probabilities.</p></>}
   {layout==='context'&&<><div className="detail-source"><span>{market.demo?'Sample data':'Market source'}</span>{market.demo?<strong>@{market.prediction.channel}</strong>:<a href={`https://www.twitch.tv/${encodeURIComponent(market.prediction.channel)}`} target="_blank" rel="noreferrer"> View @{market.prediction.channel}<ArrowUpRight size={16}/></a>}</div>{context}<p className="detail-note">Bet close is not the result time.</p>{split}<div className="detail-inline-outcomes">{market.outcomes.map((outcome,index)=><span key={outcome.id} data-side={index===0?'first':'second'}>{outcome.title} <strong>{share(outcome.points)}%</strong></span>)}</div></>}

   {bets.length?<div className="detail-own"><h3>Your play</h3>{receipt}</div>:<p className="detail-no-position">You have not bet on this market yet.</p>}
   {layout!=='context'&&<details className="detail-more"><summary>Source and timing</summary>{context}</details>}
  </div>
  {!ended&&<div className="detail-actions" aria-label="Pick result">{market.outcomes.map((outcome,index)=><Button key={outcome.id} tone={index===0?'positive':'negative'} disabled={!market.canBet} aria-label={`Bet on ${outcome.title}`} onClick={()=>onChoose(outcome.id)}><span>{outcome.title}</span><ArrowUpRight size={16}/></Button>)}{!market.canBet&&<small>Bets are closed.</small>}</div>}
 </section>;
}
