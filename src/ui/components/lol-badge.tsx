import {useState} from 'react';
import {assetUrl,lolIconPaths} from '../../brand.js';
import {championPortrait,type LolMarketKind} from '../lib/lol-market.js';

const labels:Record<LolMarketKind,string>={win:'Victory',kills:'Kills',deaths:'Deaths',assists:'Assists'};

/** Glass tile next to the title of an automatic LoL market: what it bets on and, once a game decided it, the champion played. */
export function LolBadge({kind,champion}:{kind:LolMarketKind;champion?:string|null}){
 const portrait=champion?championPortrait(champion):null,[failed,setFailed]=useState(false);
 const showChampion=!!portrait&&!failed;
 return <span className="lol-badge" data-kind={kind} data-champion={showChampion?'true':undefined} role="img" aria-label={showChampion?`${labels[kind]} · ${champion}`:labels[kind]}>
  {showChampion&&<img className="lol-badge-champion" src={portrait} alt="" width={52} height={52} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed(true)}/>}
  <img className="lol-badge-icon" src={assetUrl(lolIconPaths[kind])} alt="" width={36} height={36} decoding="async"/>
 </span>;
}
