import type {PlotReadMarket} from '../../../mobile/src/lib/plot-read-client.js';

/** PLOT values remain decimal strings so u64 balances are never rounded by JS. */
export function PlotMarketCard({market,selected,onChoose,enabled=true}:{market:PlotReadMarket;selected?:string;enabled?:boolean;onChoose:(id:string)=>void}){
 const ready=market.twitchStatus==='open'&&market.chainStatus==='open';
 const stakes=market.options.map(o=>o.stake===null?null:BigInt(o.stake));
 const total=stakes.every(v=>v!==null)?stakes.reduce<bigint>((sum,v)=>sum+v!,0n):null;
 const status=market.chainStatus===null?'Confirmando':ready?'Abierta':market.chainStatus==='resolved'?'Resuelta':market.chainStatus==='canceled'?'Cancelada':'Cerrada';
 return <article className="phone-market phone-glass phone-market-ember" data-key={market.id}>
  <div className="phone-market-top"><span className="phone-channel"><span className="streamer-avatar">{market.broadcasterId.slice(0,1).toUpperCase()}</span>{market.broadcasterId}</span><span className="phone-status">{status}</span></div>
  <h2>{market.title??'Mercado sin título confirmado'}</h2>
  <div className="phone-market-meta"><span>{total===null?'Confirmando':new Intl.NumberFormat('es-AR').format(total)} <small>PLOT en juego</small></span></div>
  {market.winnerId&&<p>Resultado Twitch: ganó {market.options.find(o=>o.id===market.winnerId)?.label??market.winnerId}; perdió {market.options.filter(o=>o.id!==market.winnerId).map(o=>o.label??o.id).join(', ')}</p>}
  <div className="phone-outcomes">{market.options.map((option,index)=><button type="button" key={option.id} className="plot-button phone-outcome" aria-pressed={selected===option.id} disabled={!ready||!enabled} onClick={()=>onChoose(option.id)}><span className="phone-outcome-name">{option.label??option.id}</span><span className="phone-percentage">{total===null||total===0n||stakes[index]===null?'—':`${(stakes[index]!*100n/total).toString()}%`}</span></button>)}</div>
 </article>;
}
