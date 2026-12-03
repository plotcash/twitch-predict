import type {NewPlotPackageId} from '../plot/packages.js';
import {formatAssetAmount} from '../markets/amount.js';
import type {Asset} from '../markets/provider.js';

export function FundingPackages({selected,onSelect,disabled,name,price,packages,asset}:{
 selected:NewPlotPackageId|null;
 onSelect:(id:NewPlotPackageId)=>void;
 disabled:boolean;
 name:string;
 price:(id:NewPlotPackageId)=>string;
 packages:{id:NewPlotPackageId;amount:string}[];
 asset:Asset;
}){
 return <fieldset className="funding-packages" disabled={disabled}>
  <legend>Choose your points</legend>
  <div className="funding-package-grid">{packages.map(({id,amount})=>
   <label key={id} className="funding-package" data-selected={selected===id}>
    <input type="radio" name={name} value={id} checked={selected===id} onChange={()=>onSelect(id)}/>
    <span><strong>{formatAssetAmount(amount,asset)} <small>{asset.symbol}</small></strong><span>{price(id)}</span></span>
   </label>
  )}</div>
 </fieldset>;
}
