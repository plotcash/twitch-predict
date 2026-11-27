import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {PlotHttpReadClient,type PlotReadMarket} from '../../mobile/src/lib/plot-read-client.js';
import {PlotMarketCard} from './components/plot-market-card.js';
function PlotMarkets(){
 const [markets,setMarkets]=useState<PlotReadMarket[]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(true),[selected,setSelected]=useState<Record<string,string>>({});
 useEffect(()=>{let active=true;new PlotHttpReadClient(location.origin).markets().then(data=>{if(active)setMarkets(data);}).catch(()=>{if(active)setError('No se pudieron consultar los mercados PLOT.');}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[]);
 return <main className="phone-app theme-ember"><div className="phone-content"><h1>Mercados PLOT</h1><p>Consulta de mercados. Las operaciones todavía no están disponibles en esta vista.</p>{loading?<p role="status">Cargando mercados…</p>:error?<p role="alert">{error}</p>:markets.length===0?<p>No hay mercados disponibles.</p>:markets.map(m=><PlotMarketCard enabled={false} key={m.id} market={m} selected={selected[m.id]} onChoose={id=>setSelected(current=>({...current,[m.id]:id}))}/>)}</div></main>;
}
createRoot(document.getElementById('plot-market-root')!).render(<PlotMarkets/>);
