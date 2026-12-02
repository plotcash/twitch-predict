/**
 * Finds League accounts by game name alone (no #tag) through the summoner search that
 * op.gg's own web uses: `lol-api-summoner.op.gg/api/v3/{region}/summoners?riot_id=`.
 * Undocumented and outside OP.GG's terms for automated use: the POC calls it only when an
 * operator searches, with a short cache (design Q7). Matching is by exact game name,
 * ignoring case and spaces; prefixes do not match and accents are not folded.
 */
import { LOL_REGIONS, type LolRegion } from './opgg-mcp.js';
import { flagLookalikes } from './lookalike.js';

export type LolCandidate = {
  riotId: string;
  region: LolRegion;
  level: number | null;
  /** Solo/duo rank, e.g. "GRANDMASTER · 1902 LP" or "DIAMOND 2 · 43 LP". */
  rank?: string;
  /** Last time OP.GG refreshed the account (ISO). */
  updatedAt?: string;
  /** OP.GG or lolpros links this account to this pro or streamer. */
  proNickname?: string;
  source: 'opgg' | 'lolpros';
  /** Why it may imitate another account; shown as text, sorted last. */
  lookalike?: string;
  /** Channel this account is already linked to, if any. */
  linkedTo?: string;
};
export type LolSearchPage = { candidates: LolCandidate[]; page: number; lastPage: number; total: number };

const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
export function formatRank(tier: unknown, division: unknown, lp: unknown): string | undefined {
  if (typeof tier !== 'string' || !tier) return undefined;
  const upper = tier.toUpperCase();
  if (['UNRANKED', 'NONE', 'NULL'].includes(upper)) return undefined;
  return `${upper}${!APEX.includes(upper) && division ? ` ${division}` : ''}${typeof lp === 'number' ? ` · ${lp} LP` : ''}`;
}

type RawSummoner = { game_name?: unknown; tagline?: unknown; level?: unknown; updated_at?: unknown; solo_tier_info?: { tier?: unknown; division?: unknown; lp?: unknown } | null; player?: { nickname?: unknown } | null };
export function toSearchPage(json: unknown, region: LolRegion): LolSearchPage {
  const body = json as { data?: unknown; meta?: { current_page?: unknown; last_page?: unknown; total?: unknown } };
  if (!Array.isArray(body?.data)) throw new Error('OP.GG no devolvió resultados de búsqueda.');
  const candidates = (body.data as RawSummoner[]).flatMap(raw => {
    if (typeof raw.game_name !== 'string' || typeof raw.tagline !== 'string' || !raw.game_name || !raw.tagline) return [];
    return [{
      riotId: `${raw.game_name}#${raw.tagline}`, region, source: 'opgg' as const,
      level: typeof raw.level === 'number' ? raw.level : null,
      rank: formatRank(raw.solo_tier_info?.tier, raw.solo_tier_info?.division, raw.solo_tier_info?.lp),
      ...(typeof raw.updated_at === 'string' ? { updatedAt: raw.updated_at } : {}),
      ...(typeof raw.player?.nickname === 'string' ? { proNickname: raw.player.nickname } : {}),
    }];
  });
  const meta = body.meta ?? {};
  return { candidates: flagLookalikes(candidates), page: Number(meta.current_page ?? 1), lastPage: Number(meta.last_page ?? 1), total: Number(meta.total ?? candidates.length) };
}

const USER_AGENT = 'plot-lol-poc/0.1 (operator account search)';
export class OpggSummonerSearch {
  private cache = new Map<string, { expires: number; page: LolSearchPage }>();
  constructor(private readonly transport: typeof fetch = fetch, private readonly timeoutMs = 10_000, private readonly ttlMs = 5 * 60_000) {}
  async accounts(name: string, region: LolRegion, page = 1): Promise<LolSearchPage> {
    const query = name.trim();
    if (!query || query.length > 40 || query.includes('#')) throw new Error('Escribí solo el nombre, sin el #tag.');
    if (!LOL_REGIONS.includes(region)) throw new Error('Región desconocida.');
    const key = `${region}:${query.toLowerCase()}:${page}`, now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expires > now) return structuredClone(hit.page);
    const url = `https://lol-api-summoner.op.gg/api/v3/${region.toLowerCase()}/summoners?${new URLSearchParams({ riot_id: query, hl: 'en_US', page: String(page) })}`;
    let response: Response;
    try { response = await this.transport(url, { headers: { accept: 'application/json', 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(this.timeoutMs) }); }
    catch (error) { throw new Error('OP.GG no respondió la búsqueda. Probá de nuevo.', { cause: error }); }
    if (response.status === 422) throw new Error('OP.GG no acepta ese nombre.');
    if (!response.ok) throw new Error(`OP.GG respondió HTTP ${response.status} a la búsqueda.`);
    const result = toSearchPage(await response.json(), region);
    if (this.cache.size >= 200) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { expires: now + this.ttlMs, page: result });
    return structuredClone(result);
  }
}
