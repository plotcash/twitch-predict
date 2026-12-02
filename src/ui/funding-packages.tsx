import {PLOT_PACKAGES,type NewPlotPackageId} from '../plot/packages.js';
import {number} from './account-client.js';

export function FundingPackages({selected,onSelect,disabled,name,price}:{selected:NewPlotPackageId|null;onSelect:(id:NewPlotPackageId)=>void;disabled:boolean;name:string;price:(id:NewPlotPackageId)=>string}){
 return <fieldset className="funding-packages" disabled={disabled}><legend>Choose your points</legend><div className="funding-package-grid">{Object.entries(PLOT_PACKAGES).map(([id,pack])=><label key={id} className="funding-package" data-selected={selected===id}><input type="radio" name={name} value={id} checked={selected===id} onChange={()=>onSelect(id as NewPlotPackageId)}/><span><strong>{number(Number(pack.plot))} <small>PLOT</small></strong><span>{price(id as NewPlotPackageId)}</span></span></label>)}</div></fieldset>;
}
