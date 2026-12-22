/**
 * "Is this player in a game right now?" read from OP.GG's Live Game page.
 *
 * The page is a Next.js app. Requesting it with `RSC: 1` returns the React Server
 * Component payload, which embeds the spectator result as
 * `"initialResult":{"data":…,"fetchedAt":…}`. `data` is the string "$undefined"
 * when the player is not in a game. This is scraping an undocumented format:
 * callers must treat any error as "unknown", never as "not in game".
 */
import type { LolRegion, RiotId } from './opgg-mcp.js';

export type LiveParticipant = { gameName: string; tagLine: string; champion: string; team: string; championId?: number; championImageUrl?: string };
export type LiveGame = {
  /** Same identifier OP.GG uses in the match history once the game ends. */
  id: string;
  startedAt: Date;
  /** OP.GG queue label, e.g. SOLORANKED, FLEXRANKED, NORMAL, ARAM_MAYHEM. */
  gameType: string;
  map: string;
  participants: LiveParticipant[];
};
export type LiveStatus = { inGame: false; fetchedAt: Date } | { inGame: true; fetchedAt: Date; game: LiveGame };

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const summonerUrl = (player: RiotId, region: LolRegion) => `https://op.gg/lol/summoners/${region.toLowerCase()}/${encodeURIComponent(`${player.gameName}-${player.tagLine}`)}`;
export const liveGameUrl = (player: RiotId, region: LolRegion) => `${summonerUrl(player, region)}/ingame`;
/** Public page of one finished game. OP.GG needs the end time (its `created_at`) next to the id. */
export const matchUrl = (player: RiotId, region: LolRegion, match: { id: string; endedAt: Date }) =>
  `${summonerUrl(player, region)}/matches/${encodeURIComponent(match.id)}/${match.endedAt.getTime()}`;

/** Returns the JSON value that starts at `start` (an object or array), honoring strings. */
function jsonValueAt(source: string, start: number): string {
  const open = source[start];
  if (open !== '{' && open !== '[') throw new Error('Se esperaba un objeto JSON.');
  let depth = 0, inString = false;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (inString) { if (char === '\\') i++; else if (char === '"') inString = false; continue; }
    if (char === '"') inString = true;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error('JSON sin cerrar.');
}

/** OP.GG answered without a live game state yet: unknown, not an outage. */
export class OpggLiveUnavailableError extends Error {
  readonly retryable = false;
  readonly transient = false;
  constructor() {
    super('OP.GG no tiene disponible el estado de la partida en vivo.');
    this.name = 'OpggLiveUnavailableError';
  }
}

export function parseLiveGamePayload(payload: string, player: RiotId): LiveStatus {
  const marker = '"initialResult":';
  const at = payload.indexOf(marker);
  if (at < 0) throw new Error('OP.GG no devolvió el estado de la partida en vivo.');
  const result = JSON.parse(jsonValueAt(payload, at + marker.length)) as { data?: unknown; fetchedAt?: unknown };
  if (typeof result.data === 'object' && result.data !== null && (result.data as { unavailable?: unknown }).unavailable === true) throw new OpggLiveUnavailableError();
  const fetchedAt = new Date(typeof result.fetchedAt === 'number' ? result.fetchedAt : NaN);
  if (Number.isNaN(fetchedAt.getTime())) throw new Error('OP.GG no indicó cuándo consultó la partida.');
  if (result.data === '$undefined' || result.data === null || result.data === undefined) return { inGame: false, fetchedAt };

  const data = result.data as { game_id?: unknown; created_at?: unknown; game_map?: unknown; game_type?: { game_type?: unknown } | unknown; teamsData?: Record<string, { participants?: unknown }> };
  const startedAt = typeof data.created_at === 'string' ? new Date(data.created_at) : new Date(NaN);
  const gameType = typeof data.game_type === 'object' && data.game_type ? (data.game_type as { game_type?: unknown }).game_type : data.game_type;
  if (typeof data.game_id !== 'string' || Number.isNaN(startedAt.getTime()) || typeof gameType !== 'string') throw new Error('OP.GG devolvió una partida en vivo incompleta.');
  const participants = Object.values(data.teamsData ?? {}).flatMap(team => Array.isArray(team?.participants) ? team.participants as Array<Record<string, unknown>> : [])
    .map(p => ({
      gameName: String(p.game_name ?? ''), tagLine: String(p.tagline ?? ''), champion: String(p.champion_name ?? ''), team: String(p.team_key ?? ''),
      ...(typeof p.champion_id === 'number' ? { championId: p.champion_id } : {}),
      ...(typeof p.champion_image_url === 'string' && /^https:\/\/opgg-static\.akamaized\.net\//.test(p.champion_image_url) ? { championImageUrl: p.champion_image_url } : {}),
    }));
  const same = (a: string, b: string) => a.normalize('NFKC').toLowerCase().replace(/\s+/g, '') === b.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  // Never attribute someone else's game to the player because the page layout changed.
  if (participants.length && !participants.some(p => same(p.gameName, player.gameName) && same(p.tagLine, player.tagLine)))
    throw new Error(`La partida en vivo no incluye a ${player.gameName}#${player.tagLine}.`);
  return { inGame: true, fetchedAt, game: { id: data.game_id, startedAt, gameType, map: typeof data.game_map === 'string' ? data.game_map : '', participants } };
}

/**
 * Rebuilds the RSC payload embedded in the HTML as `self.__next_f.push([1,"…"])`
 * chunks. The HTML is gzip-compressed (~400 KB) while the `RSC: 1` response is
 * sent uncompressed (~3 MB), so polling the HTML is much cheaper.
 */
export function rscFromHtml(html: string): string {
  const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map(match => JSON.parse(match[1]) as string);
  if (!chunks.length) throw new Error('OP.GG devolvió una página sin datos de la partida.');
  return chunks.join('');
}

export const DEFAULT_OPGG_LIVE_TIMEOUT_MS = 9_000;
const MIN_OPGG_LIVE_TIMEOUT_MS = 100;
const MAX_OPGG_LIVE_TIMEOUT_MS = 120_000;
const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_RETRY_DELAY_MS = 250;

export function opggLiveTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.OPGG_LIVE_TIMEOUT_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_OPGG_LIVE_TIMEOUT_MS;
  const value = Number(raw);
  return value >= MIN_OPGG_LIVE_TIMEOUT_MS && value <= MAX_OPGG_LIVE_TIMEOUT_MS ? value : DEFAULT_OPGG_LIVE_TIMEOUT_MS;
}

export type OpggLiveOptions = {
  timeoutMs?: number;
  failureThreshold?: number;
  cooldownMs?: number;
  retryDelayMs?: number;
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type UpstreamError = Error & { retryable?: boolean; transient?: boolean };
type BreakerState = 'closed' | 'open' | 'half-open';

function httpError(status: number): UpstreamError {
  const error = new Error(`OP.GG respondió HTTP ${status} a la partida en vivo.`) as UpstreamError;
  const transient = status >= 500 || status === 429;
  error.retryable = transient;
  error.transient = transient;
  return error;
}
const retryable = (error: unknown) => (error as UpstreamError | null)?.retryable !== false;
const countsAsFailure = (error: unknown) => (error as UpstreamError | null)?.transient !== false;

export class OpggLiveGame {
  private readonly timeoutMs: number;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly retryDelayMs: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private breaker: BreakerState = 'closed';
  private failures = 0;
  private openedAt = 0;

  constructor(private readonly transport: typeof fetch = fetch, options: OpggLiveOptions | number = {}) {
    const config = typeof options === 'number' ? { timeoutMs: options } : options;
    this.timeoutMs = config.timeoutMs ?? opggLiveTimeoutMs();
    this.failureThreshold = Math.max(1, Math.trunc(config.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD));
    this.cooldownMs = Math.max(0, config.cooldownMs ?? DEFAULT_COOLDOWN_MS);
    this.retryDelayMs = Math.max(0, config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
    this.now = config.now ?? Date.now;
    this.random = config.random ?? Math.random;
    this.sleep = config.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  }

  async status(player: RiotId, region: LolRegion): Promise<LiveStatus> {
    const admission = this.admit();
    if (!admission) throw new Error('OP.GG está en pausa tras fallas recientes.');
    try {
      const status = await this.request(player, region, admission === 'normal');
      this.reset();
      return status;
    } catch (error) {
      if (this.breaker === 'half-open') {
        if (countsAsFailure(error)) this.open();
        else this.reset();
      }
      throw error;
    }
  }

  private admit(): 'normal' | 'probe' | undefined {
    if (this.breaker === 'closed') return 'normal';
    if (this.breaker === 'open' && this.now() - this.openedAt >= this.cooldownMs) {
      this.breaker = 'half-open';
      return 'probe';
    }
    return undefined;
  }

  private async request(player: RiotId, region: LolRegion, withRetry: boolean): Promise<LiveStatus> {
    let lastError: unknown;
    for (let attempt = 0; attempt < (withRetry ? 2 : 1); attempt++) {
      if (attempt > 0) {
        if (this.breaker !== 'closed') break;
        await this.sleep(this.retryDelayMs * (0.5 + this.random()));
        if (this.breaker !== 'closed') break;
      }
      try {
        return await this.fetchOnce(player, region);
      } catch (error) {
        lastError = error;
        if (countsAsFailure(error)) this.fail();
        if (!retryable(error)) break;
      }
    }
    throw lastError;
  }

  private async fetchOnce(player: RiotId, region: LolRegion): Promise<LiveStatus> {
    const response = await this.transport(liveGameUrl(player, region), { headers: { 'user-agent': USER_AGENT, accept: 'text/html', 'accept-encoding': 'gzip, br' }, signal: AbortSignal.timeout(this.timeoutMs) });
    if (!response.ok) throw httpError(response.status);
    return parseLiveGamePayload(rscFromHtml(await response.text()), player);
  }

  private fail() {
    if (this.breaker === 'half-open' || ++this.failures >= this.failureThreshold) this.open();
  }

  private open() {
    this.breaker = 'open';
    this.openedAt = this.now();
  }

  private reset() {
    this.breaker = 'closed';
    this.failures = 0;
  }
}
