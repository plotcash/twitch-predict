import {pointFees,type PointFees} from '../../point-fees.js';

/** Shared, persisted settlement amounts; open markets display the current pool estimate. */
export function PointsFees({pool,fees,canceled=false,historical=false}:{pool:number;fees?:PointFees;canceled?:boolean;historical?:boolean}){
 const amount=(n:number)=>`${new Intl.NumberFormat('es-AR').format(n)} pts`;
 if(canceled)return <p className="points-fee-note">{'Reembolso del total apostado. Sin comisión.'}</p>;
 if(historical&&!fees)return <p className="points-fee-note">{'Liquidado antes de aplicar comisiones.'}</p>;
 const values=fees??pointFees(pool);
 return <section className="points-fees" aria-label={'Reparto del pozo'}>
  <dl>
   <div><dt>{'Pozo total'}</dt><dd>{amount(values.pool)}</dd></div>
   <div><dt>Streamer · 2%</dt><dd>{amount(values.streamer)}</dd></div>
   <div><dt>Plot · 2%</dt><dd>{amount(values.platform)}</dd></div>
   <div><dt>{'Para ganadores'}</dt><dd>{amount(values.winners)}</dd></div>
  </dl>
  <p>{'Cada comisión se redondea hacia abajo a puntos enteros. Los ganadores se reparten el resto según lo apostado.'}</p>
 </section>;
}
