/** What an automatic LoL market bets on, read from the titles of src/cloud/lol-creation.ts (rankedTemplates). */
export type LolMarketKind='win'|'kills'|'deaths'|'assists';

export function lolMarketKind(title:string|null):LolMarketKind|null{
 if(!title||!/\bnext (?:LoL )?ranked game after close\?$/.test(title))return null;
 const stat=title.match(/ over \d+(?:\.\d+)? (kills|deaths|assists) /)?.[1] as LolMarketKind|undefined;
 return stat??(/ win their next /.test(title)?'win':null);
}

// OP.GG champion names whose CommunityDragon alias is not the name without punctuation.
const aliases:Record<string,string>={wukong:'monkeyking',nunuwillump:'nunu',renataglasc:'renata'};
/** The champion's square portrait, or null for an empty name. */
export function championPortrait(champion:string){
 const key=champion.toLowerCase().replace(/[^a-z0-9]/g,'');
 return key?`https://cdn.communitydragon.org/latest/champion/${aliases[key]??key}/square`:null;
}
