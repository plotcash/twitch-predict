'use dom';
import '../../../public/points-ui.css';
import '../../../public/mobile-app.css';
import {PlotMarketCard} from '../../../src/ui/components/plot-market-card';
import type {PlotReadMarket} from '../lib/plot-read-client';
export default function PlotMarketDom({market,selected,enabled,onChoose}: {market:PlotReadMarket;selected?:string;enabled:boolean;onChoose:(id:string)=>Promise<void>;dom?:import('expo/dom').DOMProps}){
 return <div className="phone-app theme-ember" style={{height:"auto",minHeight:0}}><PlotMarketCard enabled={enabled} market={market} selected={selected} onChoose={id=>{void onChoose(id);}}/></div>;
}
