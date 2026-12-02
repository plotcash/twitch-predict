import {Check,Clock3,Radio,RotateCcw,X} from 'lucide-react';
import {LiquidMetalSurface} from './materials.js';
import type {AppMarket} from '../mobile-app-data.js';

export function StreamerMarketState({market,selected}:{market:AppMarket;selected?:string}){
 const open=market.phase==='open',resolved=market.phase==='resolved',voided=market.phase==='void',external=market.source!=='plot';
 const choice=resolved?market.outcomes.find(outcome=>outcome.id===market.winnerId):!open&&!voided&&!external?market.outcomes.find(outcome=>outcome.id===selected):undefined;
 const losers=resolved&&choice?market.outcomes.filter(outcome=>outcome.id!==choice.id):[];
 const state=voided?'void':resolved?'resolved':open?'open':external?'waiting':choice?'selected':'locked';
 const title=voided?'Market voided':resolved?(choice?`${choice.title} won`:'Result unavailable'):open?'Bets open':external?'Awaiting result':choice?.title??'Pick the winner';
 const caption=voided?'No winner. No fee.':resolved?'Result confirmed.':external?'Twitch will confirm the result.':open?'Close bets when the round ends.':choice?'Pending confirmation.':'Select one of the options below.';
 const Icon=voided?RotateCcw:resolved||choice?Check:open?Radio:Clock3;
 return <section className={open?'manager-market-state':'manager-market-state liquid-metal-frame'} data-tone={resolved||choice?'positive':'neutral'} data-state={state} role="status" aria-label="Market status">
  {!open&&<LiquidMetalSurface active={false} tone={resolved||choice?'positive':'neutral'}/>}
  <p className="manager-state-label"><Icon size={16} aria-hidden="true"/>{resolved?'Market result':voided?'Prediction voided':choice?'Winner selected':'Market status'}</p>
  <strong className="manager-state-title">{title}</strong>
  {losers.length>0&&<p className="manager-state-loser"><X size={16} aria-hidden="true"/>Lost: {losers.map(outcome=>outcome.title).join(', ')}</p>}
  <p className="manager-state-caption">{caption}</p>
 </section>;
}
