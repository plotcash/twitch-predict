import {useState} from 'react';
import {ArrowUpRight,RotateCcw} from 'lucide-react';
import {CountingAmount} from './counting-amount.js';
export function SolRefund({title,channel,refund,winner,children}:{title:string;channel:string;refund:{lamports:number;count:number;precision:number};winner?:string;children?:React.ReactNode}){
 const [expanded,setExpanded]=useState(false),amount=refund.lamports/1e9,locale='en-US';
 const formatted=new Intl.NumberFormat(locale,{maximumFractionDigits:9}).format(amount);
 return <article className="plot-resolution count" data-state="void" aria-label={'SOL refund'}><div className="resolution-content">
  <div className="resolution-meta"><span>@{channel}</span><span><RotateCcw size={13}/>{'Voided'}</span></div><h3>{title}</h3>
  <p className="resolution-result">{winner?<>{'Twitch result:'} <strong>{winner}</strong></>:('Round voided')}</p>
  <section className="resolution-personal positive" aria-label={'Your refund'}><div className="resolution-label">{'Refund of your recorded bets'}</div>
   <p className="resolution-net" style={{'--figure-length':formatted.length+1} as React.CSSProperties} aria-label={`Refund ${formatted} SOL`}><span className="resolution-net-value"><CountingAmount value={amount} fractionDigits={refund.precision} signed={false} locale={locale}/></span><span className="resolution-net-unit">SOL</span></p>
   <p className="resolution-caption">{'Net gain: 0 SOL'}</p>
  </section>
  <dl className="resolution-receipt"><div><dt>{'Recorded bet'}</dt><dd>{formatted} SOL</dd></div><div><dt>{'Refund'}</dt><dd>{formatted} SOL</dd></div></dl>
  {children}
  <button type="button" className="resolution-detail-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?('Hide details'):('View details')}<ArrowUpRight size={15}/></button>
  {expanded&&<div className="resolution-detail">{`${refund.count} ${refund.count===1?'confirmed bet':'confirmed bets'} from this wallet on this device. The recorded stake is returned, without winnings. Byte confirmed settlement on-chain.`}</div>}
 </div></article>;
}
