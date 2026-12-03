import {type ReactNode} from 'react';
import {Check,RotateCcw,ShieldCheck,Trophy,X,Minus} from 'lucide-react';
import {CountingAmount} from './counting-amount.js';
type Props={titleLink?:ReactNode;hideEmptyPersonal?:boolean;resultContent?:ReactNode;showOutcomeSummary?:boolean;title:string;channel:string;outcomes:{id:string;title:string}[];winnerId?:string;canceled:boolean;reason?:string;stake?:number;payout?:number;accountKnown?:boolean;unavailableMessage?:string;spectatorMessage?:string;hit?:boolean;material?:'solid'|'glass'|'liquid'|'count';children?:ReactNode};
export function Resolution({title,titleLink,channel,outcomes,winnerId,canceled,reason,stake=0,payout=0,accountKnown=true,unavailableMessage,spectatorMessage,hit=false,material='count',showOutcomeSummary=false,resultContent,hideEmptyPersonal=false,children}:Props){
 const played=accountKnown&&stake>0,net=payout-stake,locale='en-US';
 const fmt=(n:number)=>new Intl.NumberFormat(locale).format(n);
 const pts=(n:number)=>`${fmt(n)} pts`;
 const state=!accountKnown?'unknown':!played?'spectator':canceled?'void':hit?'won':'lost';
 const showPersonal=!hideEmptyPersonal||played;
 const winner=outcomes.find(o=>o.id===winnerId);
 const Icon=canceled?RotateCcw:hit?Trophy:played?X:Minus;
 const label=material==='count'&&played?(canceled?('Bet refunded'):net>0?('Net gain'):net<0?('Net loss'):('No gain or loss')):!accountKnown?(unavailableMessage??('Connect your account to see your result')):!played?('You did not take part'):canceled?('Bet refunded'):hit?('You got it'):('Not this time');
 const signedNet=`${net>0?'+':net<0?'−':''}${fmt(Math.abs(net))}`;
 return <article className={`plot-resolution ${material}${titleLink?' resolution-clickable':''}`} data-state={state} aria-label={`Resolution ${material==='count'?'Count':material==='liquid'?'Liquid glass':material==='glass'?'Glass':'Solid'}`}>
  <div className="resolution-content"><div className="resolution-meta"><span>@{channel}</span><span><ShieldCheck size={13}/>{canceled?('Voided'):('Resolved')}</span></div>
   <h3>{titleLink??title}</h3>
   {resultContent??(material==='count'?<p className="resolution-result">{canceled?('Round voided'):winner?<>{showOutcomeSummary?('Won'):('Result:')} <strong>{winner.title}</strong>{showOutcomeSummary&&outcomes.some(o=>o.id!==winnerId)&&<> · {'Lost'} {outcomes.filter(o=>o.id!==winnerId).map(o=>o.title).join(', ')}</>}</>:('Result confirmed')}</p>:<div className="resolution-outcomes" aria-label={'Prediction result'}>{outcomes.map(o=><div className={`resolution-outcome ${canceled?'neutral':o.id===winnerId?'winner':'loser'}`} key={o.id}><span>{canceled?<Minus size={16}/>:o.id===winnerId?<Check size={16}/>:<X size={16}/>}<strong>{o.title}</strong></span><span>{canceled?('No result'):o.id===winnerId?('Won'):('Lost')}</span></div>)}</div>)}
   {reason&&<p className="resolution-reason">{reason}</p>}
   {showPersonal&&<section className={`resolution-personal ${played&&!canceled?(net>0?'positive':net<0?'negative':'neutral'):'neutral'}`} aria-label={'Your result'}><div className="resolution-label">{material!=='count'&&<Icon size={18}/>}<span>{label}</span></div>
    {played?<><p className="resolution-net" style={{'--figure-length':fmt(Math.abs(net)).length+1} as React.CSSProperties} aria-label={`${signedNet} pts`}><span className="resolution-net-value">{material==='count'?<CountingAmount value={net} locale={locale}/>:<>{signedNet}</>}</span>{' '}<span className="resolution-net-unit">pts</span></p>{material!=='count'&&<p className="resolution-caption">{net>0?('Net gain'):net<0?('Net loss'):('No gain or loss')}</p>}</>:<p className="resolution-caption">{accountKnown?(spectatorMessage??('Your balance did not change.')):unavailableMessage?('Check the final payout in your wallet.'):('The prediction result is confirmed.')}</p>}
   </section>}
   {played&&<dl className="resolution-receipt"><div><dt>{'Your bet'}</dt><dd>{pts(stake)}</dd></div><div><dt>{canceled?('Full refund'):('Total payout')}</dt><dd>{pts(payout)}</dd></div></dl>}
   {children}
  </div>
 </article>;
}
