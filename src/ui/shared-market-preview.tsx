import {UserMarketCard} from './components/user-market-card.js';
import {demoSnapshot} from './mobile-app-data.js';

/** Static packaging fixture; the card cannot submit a transaction. */
export function SharedMarketPreview(){
 const market={...demoSnapshot().markets[0],canBet:false};
 return <main className="phone-app theme-ember"><div className="phone-content"><p>Ejemplo · Sin transacciones</p><UserMarketCard market={market} theme="ember" onDetail={()=>{}} onChoose={()=>{}} /></div></main>;
}
