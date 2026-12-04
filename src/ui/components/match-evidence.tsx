import {ExternalLink} from 'lucide-react';
import type {PlotMatch} from '../../plot/plot-read-client.js';

const results:Record<string,string>={WIN:'Win',LOSE:'Loss'};

/** The game that decided an automatic LoL market, with its public page so anyone can check the result. */
export function MatchEvidence({match}:{match:PlotMatch}){
 return <div className="match-evidence">
  <p>{match.champion&&`${match.champion} · `}{results[match.result]??'No result'} · <span aria-label={`${match.kills} kills, ${match.deaths} deaths, ${match.assists} assists`}>{match.kills}/{match.deaths}/{match.assists}</span></p>
  <a href={match.url} target="_blank" rel="noopener noreferrer">Verify on OP.GG<ExternalLink size={14} aria-hidden="true"/><span className="phone-sr-only"> (opens in a new tab)</span></a>
 </div>;
}
