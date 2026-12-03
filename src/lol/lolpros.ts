/**
 * lolpros.gg links players to their Twitch channel and all their accounts. Its JSON API
 * (`api.lolpros.gg/es/search`, `/es/profiles/<slug>`) is undocumented; the POC calls it
 * only when an operator searches (design Q2, Q7). Coverage is mostly European players:
 * an empty answer is normal, and errors never block the OP.GG search.
 */
import { LOL_REGIONS, type LolRegion } from './opgg-mcp.js';
import { formatRank, type LolCandidate } from './opgg-search.js';

type RawAccount = { server?: unknown; summoner_name?: unknown; gamename?: unknown; tagline?: unknown; rank?: { tier?: unknown; division?: unknown; league_points?: unknown } | null };
type RawProfile = { name?: unknown; slug?: unknown; social_media?: { twitch?: unknown } | null; league_player?: { accounts?: RawAccount[] } | null };

/** "30_diamond" → "DIAMOND". */
const tier = (raw: unknown) => typeof raw === 'string' ? raw.replace(/^\d+_/, '').toUpperCase() : undefined;

export function profileCandidates(profile: RawProfile): LolCandidate[] {
  const nickname = typeof profile.name === 'string' ? profile.name : undefined;
  return (profile.league_player?.accounts ?? []).flatMap(a => {
    const region = String(a.server ?? '').toUpperCase() as LolRegion;
    const name = typeof a.gamename === 'string' ? a.gamename : undefined, tag = typeof a.tagline === 'string' ? a.tagline : undefined;
    if (!LOL_REGIONS.includes(region) || !name || !tag) return [];
    return [{ riotId: `${name}#${tag}`, region, level: null, source: 'lolpros' as const, rank: formatRank(tier(a.rank?.tier), a.rank?.division, a.rank?.league_points), ...(nickname ? { proNickname: nickname } : {}) }];
  });
}

const sameLogin = (a: unknown, login: string) => typeof a === 'string' && a.trim().toLowerCase() === login;

export class Lolpros {
  private cache = new Map<string, { expires: number; candidates: LolCandidate[] }>();
  constructor(private readonly transport: typeof fetch = fetch, private readonly timeoutMs = 8000, private readonly ttlMs = 10 * 60_000) {}
  private async get(path: string): Promise<unknown> {
    const response = await this.transport(`https://api.lolpros.gg/es/${path}`, { headers: { accept: 'application/json', 'user-agent': 'plot-lol-poc/0.1 (operator account search)' }, signal: AbortSignal.timeout(this.timeoutMs) });
    if (response.status === 404) return null;
    if (response.status === 429) throw new Error('lolpros limitó las consultas por ahora; mostramos solo OP.GG. Probá en unos minutos.');
    if (!response.ok) throw new Error(`lolpros respondió HTTP ${response.status}.`);
    return response.json();
  }
  /** Accounts of the lolpros player whose Twitch channel is `login`; [] when not covered. */
  async accountsForTwitch(input: string): Promise<LolCandidate[]> {
    const login = input.trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_]{2,40}$/.test(login)) return [];
    const hit = this.cache.get(login), now = Date.now();
    if (hit && hit.expires > now) return structuredClone(hit.candidates);
    const nickname = login.replace(/^lol_/, '');
    const queries = nickname !== login && nickname.length >= 2 ? [login, nickname] : [login];
    const seen = new Set<string>();
    let candidates: LolCandidate[] = [];
    for (const query of queries) {
      const results = await this.get(`search?${new URLSearchParams({ query })}`);
      const slugs = (Array.isArray(results) ? results as RawProfile[] : []).map(r => r.slug)
        .filter((slug): slug is string => typeof slug === 'string' && /^[a-z0-9-]{1,60}$/.test(slug)).slice(0, 3);
      // Nickname searches find profiles that the Twitch login search misses.
      // Only accept an exact Twitch match on the full profile.
      for (const slug of slugs) {
        if (seen.has(slug)) continue;
        seen.add(slug);
        const profile = await this.get(`profiles/${slug}`) as RawProfile | null;
        if (profile && sameLogin(profile.social_media?.twitch, login)) {
          candidates = profileCandidates(profile);
          break;
        }
      }
      if (candidates.length) break;
    }
    if (this.cache.size >= 200) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(login, { expires: now + this.ttlMs, candidates });
    return structuredClone(candidates);
  }
}
