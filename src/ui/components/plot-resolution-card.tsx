import {Check,Minus,RotateCcw,ShieldCheck,Trophy,X} from 'lucide-react';
import type {PlotAccount} from '../../../mobile/src/lib/plot-account-client.js';
import type {PlotReadMarket} from '../../../mobile/src/lib/plot-read-client.js';
import {accountFinalized,claimAvailable} from '../../../mobile/src/lib/plot-action-guards.js';
import {formatPlot} from '../../plot/ui-bridge.js';
import {Button} from './button.js';

type PlotPosition=PlotAccount['positions'][number];

function formatSignedPlot(value:bigint):string {
 const abs=value<0n?-value:value;
 const formatted=new Intl.NumberFormat('es-AR').format(abs);
 return value>0n?`+${formatted}`:value<0n?`-${formatted}`:formatted;
}

/** Settled or active personal receipt for u64 PLOT positions without Number precision loss. */
export function PlotResolutionCard({
 market,
 account,
 position,
 busy,
 pending,
 onDetail,
 onClaim,
}:{
 market:PlotReadMarket;
 account:PlotAccount|null;
 position:PlotPosition;
 busy:boolean;
 pending:boolean;
 onDetail?:()=>void;
 onClaim:()=>void;
}){
 const confirmed=accountFinalized(account)&&market.chainStatus===position.chainStatus;
 const canceled=market.chainStatus==='canceled';
 const resolved=market.chainStatus==='resolved';
 const ended=canceled||resolved;
 const stake=BigInt(position.stake);
 const payout=confirmed&&position.payout!==null?BigInt(position.payout):null;
 const net=payout!==null?payout-stake:null;
 const chosenLabel=market.options.find(o=>o.id===position.optionId)?.label??position.optionId;
 const winner=market.winnerId?market.options.find(o=>o.id===market.winnerId):undefined;
 const losers=market.winnerId?market.options.filter(o=>o.id!==market.winnerId).map(o=>o.label??o.id).join(', '):'';
 const hit=resolved&&(market.winnerId?position.optionId===market.winnerId:payout!==null&&payout>0n);
 const title=market.title??'Mercado sin título confirmado';
 const canClaim=claimAvailable(account,market)&&!busy&&!pending;

 if(!ended){
  return <div className="phone-position-receipt">
   <dl className="phone-receipt">
    <div><dt>Tu opción</dt><dd>{chosenLabel}</dd></div>
    <div><dt>Apuesta</dt><dd>{formatPlot(position.stake)} PLOT</dd></div>
    <div><dt>Estado</dt><dd>{market.chainStatus==='open'?'Abierta · esperando cierre':'Esperando resolución'}</dd></div>
   </dl>
  </div>;
 }

 const state=canceled?'void':hit?'won':'lost';
 const PersonalIcon=canceled?RotateCcw:hit?Trophy:X;
 const personalHeading=payout===null
  ?'Confirmando liquidación on-chain'
  :canceled
   ?'Apuesta reembolsada · Sin ganancia ni pérdida'
   :net!>0n
    ?'Ganancia neta personal'
    :net!<0n
     ?'Pérdida neta personal'
     :'Sin ganancia ni pérdida';
 const personalTone=payout!==null&&!canceled?(net!>0n?'positive':net!<0n?'negative':'neutral'):'neutral';

 return <article className={`plot-resolution count${onDetail?' resolution-clickable':''}`} data-state={state} aria-label={`Resolución de ${title}`}>
  <div className="resolution-content">
   <div className="resolution-meta">
    <span>@{market.broadcasterId}</span>
    <span><ShieldCheck size={13} aria-hidden="true"/>{canceled?'Cancelada · Reembolso':'Resuelta en Devnet'}</span>
   </div>
   <h3>{onDetail?<a className="resolution-market-link" href={`?market=${encodeURIComponent(market.id)}`} onClick={event=>{if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&event.button===0){event.preventDefault();onDetail();}}}>{title}</a>:title}</h3>
   <div className="resolution-outcomes" aria-label="Resultado del mercado">
    {market.options.map(option=>{
     const label=option.label??option.id;
     const isWin=!canceled&&((market.winnerId&&option.id===market.winnerId)||(!market.winnerId&&hit&&option.id===position.optionId));
     const cls=canceled?'neutral':isWin?'winner':'loser';
     return <div className={`resolution-outcome ${cls}`} key={option.id}>
      <span>{canceled?<Minus size={15} aria-hidden="true"/>:isWin?<Check size={15} aria-hidden="true"/>:<X size={15} aria-hidden="true"/>}<strong>{label}</strong></span>
      <span>{canceled?'Anulada':isWin?'Ganó':'Perdió'}</span>
     </div>;
    })}
   </div>
   {winner&&!canceled&&<p className="resolution-result" style={{marginTop:10}}>Resultado oficial: ganó <strong>{winner.label??winner.id}</strong>{losers?` · perdió ${losers}`:''}</p>}
   <section className={`resolution-personal ${personalTone}`} aria-label="Tu resultado personal">
    <div className="resolution-label"><PersonalIcon size={17} aria-hidden="true"/><span>{personalHeading}</span></div>
    {payout!==null&&net!==null?(
     <p className="resolution-net" aria-label={`Neto ${formatSignedPlot(net)} PLOT`}>
      <span className="resolution-net-value">{formatSignedPlot(net)}</span>{' '}
      <span className="resolution-net-unit">PLOT</span>
     </p>
    ):(
     <p className="resolution-caption">Cobro y neto: confirmando lectura finalizada.</p>
    )}
   </section>
   <dl className="resolution-receipt" style={{display:'grid',gridTemplateColumns:'1fr auto',gap:'8px 16px'}}>
    <dt>Tu opción</dt><dd>{chosenLabel}</dd>
    <dt>Tu apuesta</dt><dd>{formatPlot(position.stake)} PLOT</dd>
    <dt>{canceled?'Cobro total (reembolso)':'Cobro total (incluye apuesta)'}</dt>
    <dd>{payout===null?'Confirmando':`${formatPlot(payout.toString())} PLOT`}</dd>
    <dt>Neto</dt>
    <dd>{net===null?'Confirmando':`${formatSignedPlot(net)} PLOT`}</dd>
    <dt>Comisión streamer / tesorería</dt>
    <dd>{market.streamerFee===null||market.treasuryFee===null?'Confirmando':`${formatPlot(market.streamerFee)} PLOT / ${formatPlot(market.treasuryFee)} PLOT`}</dd>
   </dl>
   <p className="resolution-caption" style={{marginTop:10}}>
    Tu opción: {chosenLabel} · Apuesta: {position.stake} PLOT · {payout===null||net===null?'Cobro y neto: confirmando':`Cobro total: ${payout.toString()} PLOT · Neto: ${(payout-stake).toString()} PLOT`}
   </p>
   <Button
    type="button"
    className="points-claim"
    disabled={!canClaim}
    onClick={onClaim}
   >
    {position.claimed?'Cobrado':payout===0n?'Sin cobro disponible':'Preparar cobro'}
   </Button>
  </div>
 </article>;
}
