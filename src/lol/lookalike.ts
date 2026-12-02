/**
 * Flags Riot IDs that imitate another account: letters from other alphabets mixed into
 * Latin text, invisible spaces, or a "skeleton" equal to another candidate's (0 for O).
 * Reasons are plain Spanish text for the operator; nothing is hidden because of them.
 */

/** Characters that render like Latin letters or digits. Small on purpose: the common cases. */
const CONFUSABLE: Record<string, string> = {
  // Greek
  'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X',
  'α': 'a', 'ο': 'o', 'ρ': 'p', 'ν': 'v', 'ι': 'i', 'κ': 'k',
  // Cyrillic
  'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X', 'І': 'I',
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i',
  // Look-alike symbols
  'º': 'o', '°': 'o',
};
/** º is a Latin "letter" for Unicode, but in a name it imitates an o. */
const SYMBOLS = new Set(['º', '°']);
const SCRIPT_NAME = (char: string) => /\p{Script=Greek}/u.test(char) ? 'griega' : /\p{Script=Cyrillic}/u.test(char) ? 'cirílica' : 'de otro alfabeto';
/** No-break, zero-width and other invisible spaces (built from code points so the source stays plain ASCII). */
const INVISIBLE_CHARS = [0xa0, 0x202f, 0x2060, 0xfeff, ...Array.from({ length: 0x200f - 0x2000 + 1 }, (_, i) => 0x2000 + i)].map(c => String.fromCharCode(c));
const INVISIBLE = new RegExp(`[${INVISIBLE_CHARS.join('')}]`, 'u');

/** Folds confusables, digits that imitate letters, case and spaces, so imitations collide. */
export function skeleton(riotId: string) {
  return [...riotId.normalize('NFKC')].map(c => CONFUSABLE[c] ?? c).join('')
    .toLowerCase().replace(/0/g, 'o').replace(/[1|]/g, 'l').replace(/i/g, 'l').replace(/5/g, 's')
    .replace(/\s/gu, '').replace(new RegExp(`[${INVISIBLE_CHARS.join('')}]`, 'gu'), '');
}

/** Why this Riot ID looks like an imitation on its own (no other account needed). */
export function lookalikeReason(gameName: string, tagLine: string): string | undefined {
  for (const [part, label] of [[gameName, 'El nombre'], [tagLine, 'El tag']] as const) {
    if (INVISIBLE.test(part) || part !== part.trim()) return `${label} tiene un espacio invisible o extra.`;
    const latin = /\p{Script=Latin}/u.test(part);
    const foreign = [...part].find(c => CONFUSABLE[c] && !/\p{Script=Latin}/u.test(c) && /\p{L}/u.test(c));
    // A name fully in another alphabet is legitimate; a single foreign letter among Latin ones is not.
    if (foreign && (latin || /^[A-Z0-9]+$/.test([...part].map(c => CONFUSABLE[c] ?? c).join(''))))
      return `${label} usa una letra ${SCRIPT_NAME(foreign)} (${foreign}) en lugar de ${CONFUSABLE[foreign]}.`;
    const symbol = [...part].find(c => SYMBOLS.has(c));
    if (symbol) return `${label} usa el símbolo ${symbol} en lugar de ${CONFUSABLE[symbol]}.`;
  }
  return undefined;
}

type Rankable = { riotId: string; level: number | null; proNickname?: string; lookalike?: string };

/**
 * Marks imitations within one result list: own reasons first, then accounts whose skeleton
 * equals a stronger account's (pro-linked, or higher level). Returns the same objects.
 */
export function flagLookalikes<T extends Rankable>(candidates: T[]): T[] {
  for (const c of candidates) {
    const [name, tag] = splitRiotId(c.riotId);
    c.lookalike ??= lookalikeReason(name, tag);
  }
  const strength = (c: T) => (c.proNickname ? 1e6 : 0) + (c.lookalike ? -1e6 : 0) + (c.level ?? 0);
  const groups = new Map<string, T[]>();
  for (const c of candidates) groups.set(skeleton(c.riotId), [...(groups.get(skeleton(c.riotId)) ?? []), c]);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const original = [...group].sort((a, b) => strength(b) - strength(a))[0];
    for (const c of group) if (c !== original) c.lookalike ??= `Se parece a ${original.riotId}, que es otra cuenta.`;
  }
  return candidates;
}

export function splitRiotId(riotId: string): [string, string] {
  const at = riotId.lastIndexOf('#');
  return at < 0 ? [riotId, ''] : [riotId.slice(0, at), riotId.slice(at + 1)];
}
