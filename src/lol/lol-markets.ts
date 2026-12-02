/**
 * POC: point markets on a streamer's next ranked League of Legends game: whether they win,
 * and whether they go over their usual kills, deaths and assists (lines from recent games).
 *
 * Operators link a Twitch channel to one or more Riot accounts. Each channel goes
 * through rounds:
 *   1. idle   → a market opens: automatically while OP.GG shows every account out of
 *               a game (if `autoOpen`), or when the operator opens it.
 *   2. open   → bets close when any account starts an eligible game after the market
 *               opened, when the window ends, or when the operator closes them.
 *   3. locked → once that game appears in that account's match history, the round
 *               resolves WIN/LOSE. Remakes, games that started before the market, no game
 *               in time, a missing result or an operator cancel refund every bet.
 *
 * Every market of a round shares its lifecycle: they open, lock and resolve (or refund)
 * with the same game. Markets are Twitch-shaped predictions handed to `Points.accept`,
 * which already handles bets, locking, payouts and refunds. Points only: no real money moves.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Prediction } from '../prediction.js';
import { LOL_REGIONS, parseRiotId, type LolMatch, type LolProfile, type LolRegion, type RiotId } from './opgg-mcp.js';
import type { LiveStatus } from './opgg-live.js';
import { REMAKE_MAX_SECONDS } from './next-game.js';
import type { LolCandidate, LolSearchPage } from './opgg-search.js';
import { LOL_TWITCH_GAME_ID, type TwitchStreamInfo } from '../twitch-stream.js';
import type { ChampionHint } from './champion-vision.js';

export const LOL_PREDICTION_PREFIX = 'lol-';
export const DEFAULT_LOL_QUEUES = ['SOLORANKED', 'FLEXRANKED'] as const;
export const DEFAULT_WINDOW_SECONDS = 1800;
export const MAX_ACCOUNTS_PER_CHANNEL = 5;
export const MAX_CHANNELS = 20;
/** After bets close without a game, wait this long for one to start before refunding. */
export const START_GRACE_MS = 15 * 60_000;
/** Longest game plus OP.GG indexing delay, counted from the game start. */
export const RESULT_GRACE_MS = 90 * 60_000;
/** Same game if the history start time is this close to the live start time (ids are compared first). */
const START_MATCH_TOLERANCE_MS = 3 * 60_000;
const WIN = 'win', LOSE = 'lose', OVER = 'over', UNDER = 'under';
/** Stat lines use the player's last ranked games; fewer than this opens only the win market. */
export const STAT_SAMPLE_GAMES = 10;
export const STAT_MIN_GAMES = 3;
export const LOL_STATS = ['kills', 'deaths', 'assists'] as const;
export type LolStat = typeof LOL_STATS[number];

const regionInput = z.string().transform(s => s.toUpperCase()).pipe(z.enum(LOL_REGIONS as [LolRegion, ...LolRegion[]]));
export const lolAccountInput = z.object({ riotId: z.string().trim().min(5).max(40), region: regionInput });
/** An account in a link request; new accounts carry the token from `verify` (design Q6). */
const lolLinkAccountInput = lolAccountInput.extend({ verification: z.string().max(600).optional() });
export const lolLinkInput = z.object({
  channel: z.string().trim().regex(/^@?[a-zA-Z0-9_]{1,40}$/).transform(s => s.replace(/^@/, '').toLowerCase()),
  displayName: z.string().trim().min(1).max(60).optional(),
  accounts: z.array(lolLinkAccountInput).min(1).max(MAX_ACCOUNTS_PER_CHANNEL),
  autoOpen: z.boolean().optional(),
  windowSeconds: z.number().int().min(60).max(1800).optional(),
  queues: z.array(z.string().regex(/^[A-Z_]{2,40}$/)).min(1).max(10).optional(),
});
export type LolLinkInput = z.input<typeof lolLinkInput>;
export type LolAccount = {
  riotId: string; region: LolRegion; profile?: Omit<LolProfile, 'riotId' | 'region'>;
  /** Seen in a live game while the channel streamed LoL; absent on accounts linked before verification existed. */
  verified?: { at: string; gameId: string; champion: string };
};

type RoundStatus = 'ACTIVE' | 'LOCKED' | 'RESOLVED' | 'CANCELED';
export type LolRound = {
  predictionId: string;
  createdAt: string;
  windowSeconds: number;
  status: RoundStatus;
  openedBy: 'auto' | 'operator';
  closedBy?: 'game' | 'window' | 'operator';
  lockedAt?: string;
  endedAt?: string;
  /** Account whose game decides the round. */
  riotId?: string;
  region?: LolRegion;
  gameId?: string;
  gameStartedAt?: string;
  winningOutcomeId?: string;
  reason?: string;
  result?: { champion: string; kills: number; deaths: number; assists: number; lengthSeconds: number };
  /** Over/under markets opened with the round; absent when there were not enough recent games. */
  stats?: LolStatLine[];
};
/** "Over `line`" wins when the stat is strictly greater; lines end in .5 so there is no push. */
export type LolStatLine = { stat: LolStat; line: number; average: number; games: number };
export type LolAccountLive = { riotId: string; checkedAt: string; inGame?: boolean; gameType?: string; gameId?: string; startedAt?: string; error?: string };
export type LolLink = {
  channel: string;
  displayName?: string;
  accounts: LolAccount[];
  autoOpen: boolean;
  windowSeconds: number;
  queues: string[];
  linkedAt: string;
  round?: LolRound;
  history: LolRound[];
  live: LolAccountLive[];
  lastError?: string;
};
type State = { version: 2; links: Record<string, LolLink> };

export type LolDeps = {
  live: { status(player: RiotId, region: LolRegion): Promise<LiveStatus> };
  history: { recentMatches(player: RiotId, region: LolRegion, limit?: number): Promise<LolMatch[]> };
  /** Confirms a Riot ID exists when it is linked; omitted in tests that do not need it. */
  profiles?: { profile(player: RiotId, region: LolRegion): Promise<LolProfile> };
  /** Name-only account search (OP.GG) and Twitch-login lookup (lolpros). */
  search?: { accounts(name: string, region: LolRegion, page?: number): Promise<LolSearchPage> };
  lolpros?: { accountsForTwitch(login: string): Promise<LolCandidate[]> };
  /** Live channel state and preview image. */
  stream?: { info(login: string): Promise<TwitchStreamInfo>; preview(url: string): Promise<{ dataUrl: string; ageSeconds?: number }> };
  /** Optional AI hint: which of the given champions the stream shows. */
  vision?: { check(imageDataUrl: string, champions: string[]): Promise<ChampionHint> };
  /** When set, every new account needs a verification token signed with this secret. */
  verificationSecret?: string;
  /** `Points.accept`: creates or advances the market. */
  publish(prediction: Prediction): Promise<unknown>;
  now?: () => number;
  /** Per-channel step deadline; defaults to LINK_DEADLINE_MS. */
  deadlineMs?: number;
};

const iso = (ms: number) => new Date(ms).toISOString();
const terminal = (round?: LolRound) => !round || round.status === 'RESOLVED' || round.status === 'CANCELED';
const accountKey = (account: { riotId: string; region: string }) => `${account.region}:${account.riotId.normalize('NFKC').toLowerCase().replace(/\s+/g, '')}`;
export const isLolPrediction = (id: string) => id.startsWith(LOL_PREDICTION_PREFIX);

const decimal = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
const STAT_TITLE: Record<LolStat, (name: string, line: string) => string> = {
  kills: (name, line) => `¿${name} hace más de ${line} kills en su próxima ranked?`,
  deaths: (name, line) => `¿${name} muere más de ${line} veces en su próxima ranked?`,
  assists: (name, line) => `¿${name} hace más de ${line} asistencias en su próxima ranked?`,
};
export const statPredictionId = (round: LolRound, stat: LolStat) => `${round.predictionId}-${stat}`;

/** The round's markets: who wins, then one over/under per stat line. */
export function predictionsFor(link: LolLink, round: LolRound): Prediction[] {
  const name = link.displayName ?? link.channel;
  const shared = {
    channel: link.channel, status: round.status, createdAt: round.createdAt,
    predictionWindowSeconds: round.windowSeconds, lockedAt: round.lockedAt ?? null, endedAt: round.endedAt ?? null,
  };
  const resolved = round.status === 'RESOLVED' && round.result;
  return [
    { ...shared, id: round.predictionId, title: `¿${name} gana su próxima partida ranked de LoL?`,
      outcomes: [{ id: WIN, title: 'Gana' }, { id: LOSE, title: 'Pierde' }], winningOutcomeId: round.winningOutcomeId ?? null },
    ...(round.stats ?? []).map(({ stat, line }) => ({
      ...shared, id: statPredictionId(round, stat), title: STAT_TITLE[stat](name, decimal(line)),
      outcomes: [{ id: OVER, title: `Más de ${decimal(line)}` }, { id: UNDER, title: `Menos de ${decimal(line)}` }],
      winningOutcomeId: resolved ? (round.result![stat] > line ? OVER : UNDER) : null,
    })),
  ];
}

/** The .5 line closest to the average (no ties): 6.2 kills gives 6.5, 3.6 gives 3.5. */
export const statLine = (average: number) => Math.floor(average) + 0.5;

/**
 * Lines from the channel's last ranked games across all its accounts (remakes excluded).
 * A failed history read only drops that account; no lines at all means only the win market.
 */
export async function statLines(link: LolLink, deps: Pick<LolDeps, 'history'>): Promise<{ stats: LolStatLine[]; error?: string }> {
  const queues = new Set(link.queues), errors: string[] = [];
  const histories = await Promise.all(link.accounts.map(async account => {
    try { return await deps.history.recentMatches(parseRiotId(account.riotId), account.region, 20); }
    catch (error) { errors.push(`${account.riotId}: ${(error as Error).message}`); return []; }
  }));
  const games = histories.flat()
    .filter(m => queues.has(m.gameType) && m.lengthSeconds >= REMAKE_MAX_SECONDS && (m.result === 'WIN' || m.result === 'LOSE'))
    .sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime())
    .slice(0, STAT_SAMPLE_GAMES);
  const error = errors.length ? `Historial para las líneas: ${errors.join('; ')}` : undefined;
  if (games.length < STAT_MIN_GAMES) return { stats: [], error };
  return {
    stats: LOL_STATS.map(stat => {
      const average = Math.round(games.reduce((n, m) => n + m[stat], 0) / games.length * 10) / 10;
      return { stat, line: statLine(average), average, games: games.length };
    }),
    error,
  };
}

async function openRound(link: LolLink, deps: Pick<LolDeps, 'history'>, nowMs: number, openedBy: LolRound['openedBy']): Promise<LolRound> {
  const round = newRound(link, nowMs, openedBy);
  const { stats, error } = await statLines(link, deps);
  if (stats.length) round.stats = stats;
  if (error) link.lastError = [link.lastError, error].filter(Boolean).join(' · ');
  return round;
}

function newRound(link: LolLink, nowMs: number, openedBy: LolRound['openedBy']): LolRound {
  const createdAt = iso(nowMs);
  return {
    predictionId: LOL_PREDICTION_PREFIX + createHash('sha256').update(`${link.channel}:${createdAt}`).digest('hex').slice(0, 24),
    createdAt, windowSeconds: link.windowSeconds, status: 'ACTIVE', openedBy,
  };
}

function finish(round: LolRound, nowMs: number, status: 'RESOLVED' | 'CANCELED', reason: string, extra: Partial<LolRound> = {}) {
  Object.assign(round, { status, reason, endedAt: iso(nowMs), lockedAt: round.lockedAt ?? iso(nowMs) }, extra);
}

/** Moves a finished round to the history so the next one can start. */
function archive(link: LolLink) {
  if (link.round && terminal(link.round)) { link.history = [link.round, ...link.history].slice(0, 20); link.round = undefined; }
}

type Observed = { account: LolAccount; status?: LiveStatus; error?: string };
async function observe(link: LolLink, deps: Pick<LolDeps, 'live'>): Promise<Observed[]> {
  return Promise.all(link.accounts.map(async account => {
    try { return { account, status: await deps.live.status(parseRiotId(account.riotId), account.region) }; }
    catch (error) { return { account, error: (error as Error).message }; }
  }));
}

/**
 * One step of the round state machine. Reads OP.GG through `deps` and returns the
 * updated link; the caller persists it and publishes the prediction.
 */
export async function advance(link: LolLink, deps: Pick<LolDeps, 'live' | 'history'>, nowMs: number): Promise<LolLink> {
  const next: LolLink = structuredClone(link);
  const queues = new Set(next.queues);
  const observed = await observe(next, deps);
  next.live = observed.map(o => o.status
    ? (o.status.inGame
      ? { riotId: o.account.riotId, checkedAt: iso(nowMs), inGame: true, gameType: o.status.game.gameType, gameId: o.status.game.id, startedAt: o.status.game.startedAt.toISOString() }
      : { riotId: o.account.riotId, checkedAt: iso(nowMs), inGame: false })
    : { riotId: o.account.riotId, checkedAt: iso(nowMs), error: o.error });
  const failures = observed.filter(o => o.error);
  next.lastError = failures.length ? `Partida en vivo: ${failures.map(o => `${o.account.riotId}: ${o.error}`).join('; ')}` : undefined;
  // Unknown is never treated as "not in game": no market opens on a guess.
  const allOut = !failures.length && observed.every(o => o.status && !o.status.inGame);
  const eligible = observed
    .flatMap(o => o.status?.inGame && queues.has(o.status.game.gameType) ? [{ account: o.account, game: o.status.game }] : [])
    .sort((a, b) => a.game.startedAt.getTime() - b.game.startedAt.getTime())[0];

  // 1. Idle.
  if (terminal(next.round)) {
    archive(next);
    if (next.autoOpen && allOut) next.round = await openRound(next, deps, nowMs, 'auto');
    return next;
  }

  const round = next.round!;
  const openedAt = Date.parse(round.createdAt);
  const closesAt = openedAt + round.windowSeconds * 1000;
  // An operator close moves the deadline for a game to start forward.
  const betsClosedAt = round.lockedAt ? Math.min(Date.parse(round.lockedAt), closesAt) : closesAt;

  // 2. Waiting for the game.
  if (!round.gameId) {
    if (eligible) {
      const started = eligible.game.startedAt.getTime();
      if (started < openedAt) { finish(round, nowMs, 'CANCELED', `${eligible.account.riotId} ya estaba en partida cuando se abrió el mercado.`); return next; }
      if (started >= betsClosedAt + START_GRACE_MS) { finish(round, nowMs, 'CANCELED', 'La partida empezó demasiado tarde.'); return next; }
      Object.assign(round, { gameId: eligible.game.id, gameStartedAt: eligible.game.startedAt.toISOString(), riotId: eligible.account.riotId, region: eligible.account.region });
      if (round.status === 'ACTIVE') Object.assign(round, { status: 'LOCKED', lockedAt: iso(nowMs), closedBy: 'game' });
      return next;
    }
    if (nowMs >= closesAt && round.status === 'ACTIVE') Object.assign(round, { status: 'LOCKED', lockedAt: iso(closesAt), closedBy: 'window' });
    if (nowMs >= betsClosedAt + START_GRACE_MS) finish(round, nowMs, 'CANCELED', 'No empezó ninguna partida ranked a tiempo.');
    return next;
  }

  // 3. Game tracked: wait until it leaves the live view, then read the final result.
  const gameStarted = Date.parse(round.gameStartedAt!);
  const playing = observed.find(o => o.account.riotId === round.riotId && o.account.region === round.region);
  if (playing?.status?.inGame && playing.status.game.id === round.gameId) return next;
  let matches: LolMatch[] = [];
  try { matches = await deps.history.recentMatches(parseRiotId(round.riotId!), round.region!, 10); }
  catch (error) { next.lastError = `Historial: ${(error as Error).message}`; }
  const match = matches.find(m => m.id === round.gameId)
    ?? matches.find(m => queues.has(m.gameType) && Math.abs(m.startedAt.getTime() - gameStarted) <= START_MATCH_TOLERANCE_MS);
  if (match) {
    const result = { champion: match.champion, kills: match.kills, deaths: match.deaths, assists: match.assists, lengthSeconds: match.lengthSeconds };
    if (match.lengthSeconds < REMAKE_MAX_SECONDS) finish(round, nowMs, 'CANCELED', 'La partida fue un remake.', { result });
    else if (match.result === 'WIN') finish(round, nowMs, 'RESOLVED', 'Resultado confirmado por OP.GG.', { winningOutcomeId: WIN, result });
    else if (match.result === 'LOSE') finish(round, nowMs, 'RESOLVED', 'Resultado confirmado por OP.GG.', { winningOutcomeId: LOSE, result });
    else finish(round, nowMs, 'CANCELED', `Resultado no reconocido: ${match.result}.`, { result });
  } else if (nowMs >= gameStarted + RESULT_GRACE_MS) finish(round, nowMs, 'CANCELED', 'OP.GG no publicó el resultado a tiempo.');
  return next;
}

/** Upper bound for one channel's step (live checks + history + publish). */
export const LINK_DEADLINE_MS = 45_000;
export class DeadlineError extends Error {}
async function withDeadline<T>(ms: number, label: string, task: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DeadlineError(`${label} tardó más de ${ms / 1000} s; se reintenta en el próximo ciclo.`)), ms); });
  try { return await Promise.race([task(), deadline]); } finally { clearTimeout(timer); }
}

export type OperatorAction = 'open' | 'lock' | 'cancel';

export const VERIFICATION_TTL_MS = 15 * 60_000;
type VerificationClaims = { channel: string; account: string; gameId: string; champion: string; exp: number };
const channelInput = z.string().trim().regex(/^@?[a-zA-Z0-9_]{1,40}$/).transform(s => s.replace(/^@/, '').toLowerCase());
export const lolSearchInput = z.object({
  channel: channelInput.optional(),
  name: z.string().trim().max(40).optional().default(''),
  region: regionInput,
  page: z.number().int().min(1).max(50).optional().default(1),
}).refine(i => i.name || i.channel, 'Escribí un nombre o elegí el canal.');
export const lolVerifyInput = z.object({ channel: channelInput, accounts: z.array(lolAccountInput).min(1).max(3) });
export type LolVerifiedAccount = {
  riotId: string; region: LolRegion; inGame: boolean; verified: boolean; reason: string; verification?: string;
  game?: { gameId: string; gameType: string; startedAt: string; champion: string; championImageUrl?: string };
};
export type LolVerification = {
  channel: string; stream: TwitchStreamInfo; preview?: { dataUrl: string; ageSeconds?: number };
  accounts: LolVerifiedAccount[]; hint?: ChampionHint; checkedAt: string;
};
const samePlayer = (a: string, b: string) => a.normalize('NFKC').toLowerCase().replace(/\s+/g, '') === b.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export class LolMarkets {
  private state: State = { version: 2, links: {} };
  private queue: Promise<unknown> = Promise.resolve();
  private ticking?: Promise<void>;
  constructor(private readonly directory: string, private readonly deps: LolDeps) {}
  private get now() { return this.deps.now ?? Date.now; }
  private get file() { return `${this.directory}/lol-markets.json`; }

  async load() {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as { version: number; links: Record<string, Partial<LolLink> & { riotId?: string; region?: LolRegion }> };
      if (parsed.version !== 1 && parsed.version !== 2) throw new Error('Unsupported LoL markets database');
      // Version 1 stored a single Riot ID per channel.
      for (const link of Object.values(parsed.links)) {
        if (!link.accounts && link.riotId && link.region) link.accounts = [{ riotId: link.riotId, region: link.region }];
        delete link.riotId; delete link.region;
        link.autoOpen ??= true;
        if (!Array.isArray(link.live)) link.live = [];
        for (const round of [link.round, ...(link.history ?? [])]) if (round) round.openedBy ??= 'auto';
      }
      this.state = { version: 2, links: parsed.links as Record<string, LolLink> };
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  private async save() {
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(this.state, null, 1), { mode: 0o600 });
    await rename(temporary, this.file);
  }
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
  private required(channel: string) {
    const link = this.state.links[channel.toLowerCase()];
    if (!link) throw new Error('Ese canal no tiene cuentas de LoL vinculadas.');
    return link;
  }

  links() { return Object.values(this.state.links).sort((a, b) => a.channel.localeCompare(b.channel)).map(link => structuredClone(link)); }

  /** Looks up a Riot ID on OP.GG so the operator can confirm it before linking. */
  async lookup(input: z.input<typeof lolAccountInput>): Promise<LolProfile> {
    const account = lolAccountInput.parse(input);
    if (!this.deps.profiles) throw new Error('La búsqueda de cuentas no está disponible.');
    return this.deps.profiles.profile(parseRiotId(account.riotId), account.region);
  }

  /** Candidates for a name seen on screen: lolpros accounts of the channel first, then OP.GG by name. */
  async search(input: z.input<typeof lolSearchInput>) {
    const { channel, name, region, page } = lolSearchInput.parse(input);
    if (!this.deps.search) throw new Error('La búsqueda de cuentas no está disponible.');
    const [pros, found] = await Promise.all([
      channel && page === 1 && this.deps.lolpros ? this.deps.lolpros.accountsForTwitch(channel).then(c => ({ c }), (e: Error) => ({ c: [] as LolCandidate[], error: e.message })) : Promise.resolve({ c: [] as LolCandidate[] }),
      name ? this.deps.search.accounts(name, region, page) : Promise.resolve<LolSearchPage>({ candidates: [], page: 1, lastPage: 1, total: 0 }),
    ]);
    const owners = new Map(Object.values(this.state.links).flatMap(l => l.accounts.map(a => [accountKey(a), l.channel] as const)));
    const merged = new Map<string, LolCandidate>();
    for (const candidate of [...pros.c, ...found.candidates]) {
      const key = `${candidate.region}:${candidate.riotId.normalize("NFC").toLowerCase()}`, previous = merged.get(key);
      // The same account from both sources keeps the lolpros identity and OP.GG's level/activity.
      merged.set(key, previous ? { ...candidate, ...previous, level: previous.level ?? candidate.level, updatedAt: previous.updatedAt ?? candidate.updatedAt, lookalike: previous.lookalike ?? candidate.lookalike } : { ...candidate });
    }
    const candidates = [...merged.values()].map(c => { const owner = owners.get(accountKey(c)); return owner && owner !== channel ? { ...c, linkedTo: owner } : c; });
    candidates.sort((a, b) => Number(!!a.lookalike) - Number(!!b.lookalike));
    return { candidates, page: found.page, lastPage: found.lastPage, total: found.total, ...('error' in pros && pros.error ? { warning: `lolpros: ${pros.error}` } : {}) };
  }

  /**
   * Live check for 1–3 candidate accounts of a channel: is the channel streaming LoL, is each
   * account in a game right now and with which champion, and (optionally) which of those
   * champions the stream preview shows. Verified accounts get a short-lived signed token.
   */
  async verify(input: z.input<typeof lolVerifyInput>): Promise<LolVerification> {
    const { channel, accounts } = lolVerifyInput.parse(input);
    if (!this.deps.stream) throw new Error('La verificación en vivo no está disponible.');
    const nowMs = this.now();
    const stream = await this.deps.stream.info(channel);
    const streamingLol = stream.live && stream.gameId === LOL_TWITCH_GAME_ID;
    const checks = await Promise.all(accounts.map(async (account): Promise<LolVerifiedAccount> => {
      const player = parseRiotId(account.riotId);
      try {
        const status = await this.deps.live.status(player, account.region);
        if (!status.inGame) return { ...account, inGame: false, verified: false, reason: 'No está en partida ahora.' };
        const me = status.game.participants.find(p => samePlayer(p.gameName, player.gameName) && samePlayer(p.tagLine, player.tagLine));
        const game = { gameId: status.game.id, gameType: status.game.gameType, startedAt: status.game.startedAt.toISOString(), champion: me?.champion ?? '', ...(me?.championImageUrl ? { championImageUrl: me.championImageUrl } : {}) };
        if (!streamingLol) return { ...account, inGame: true, game, verified: false, reason: stream.live ? `@${channel} no está transmitiendo League of Legends.` : `@${channel} no está en vivo.` };
        const verification = this.sign({ channel, account: accountKey(account), gameId: game.gameId, champion: game.champion, exp: nowMs + VERIFICATION_TTL_MS });
        return { ...account, inGame: true, game, verified: true, reason: 'En partida mientras el canal transmite LoL.', verification };
      } catch (error) { return { ...account, inGame: false, verified: false, reason: `OP.GG: ${(error as Error).message}` }; }
    }));
    let preview: LolVerification['preview'], hint: ChampionHint | undefined;
    if (stream.live && stream.previewImageUrl) {
      try { preview = await this.deps.stream.preview(stream.previewImageUrl); } catch (error) { hint = { error: (error as Error).message }; }
    }
    const champions = [...new Set(checks.flatMap(c => c.game?.champion ? [c.game.champion] : []))];
    if (preview && champions.length && this.deps.vision) hint = await this.deps.vision.check(preview.dataUrl, champions).catch((e: Error) => ({ error: e.message }));
    return { channel, stream, ...(preview ? { preview } : {}), accounts: checks, ...(hint ? { hint } : {}), checkedAt: iso(nowMs) };
  }

  private sign(claims: VerificationClaims) {
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${body}.${createHmac('sha256', this.deps.verificationSecret ?? '').update(body).digest('base64url')}`;
  }
  /** Claims of a valid, unexpired token for this channel and account; throws otherwise. */
  private verified(token: string | undefined, channel: string, account: { riotId: string; region: LolRegion }): VerificationClaims {
    const fail = () => new Error(`Verificá ${account.riotId} en vivo antes de vincularla: tiene que estar en partida mientras @${channel} transmite LoL.`);
    if (!token || !this.deps.verificationSecret) throw fail();
    const [body, signature] = token.split('.');
    const expected = createHmac('sha256', this.deps.verificationSecret).update(body ?? '').digest();
    const given = Buffer.from(signature ?? '', 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw fail();
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as VerificationClaims;
    if (claims.channel !== channel || claims.account !== accountKey(account)) throw fail();
    if (claims.exp < this.now()) throw new Error(`La verificación de ${account.riotId} venció. Comprobala en vivo de nuevo.`);
    return claims;
  }

  /** Creates a channel or replaces its accounts and settings. */
  async saveLink(input: LolLinkInput) {
    const parsed = lolLinkInput.parse(input);
    for (const account of parsed.accounts) parseRiotId(account.riotId);
    const keys = parsed.accounts.map(accountKey);
    if (new Set(keys).size !== keys.length) throw new Error('Hay una cuenta repetida.');
    return this.serial(async () => {
      const existing = this.state.links[parsed.channel];
      if (!existing && Object.keys(this.state.links).length >= MAX_CHANNELS) throw new Error(`Máximo ${MAX_CHANNELS} streamers de LoL en esta POC.`);
      for (const other of Object.values(this.state.links)) {
        if (other.channel === parsed.channel) continue;
        const taken = other.accounts.find(a => keys.includes(accountKey(a)));
        if (taken) throw new Error(`${taken.riotId} ya está vinculada a @${other.channel}.`);
      }
      const round = existing?.round;
      if (round?.gameId && !parsed.accounts.some(a => a.riotId === round.riotId && a.region === round.region))
        throw new Error(`No se puede quitar ${round.riotId}: su partida decide el mercado en curso.`);
      // Only accounts that are new to this channel are looked up again.
      const known = new Map((existing?.accounts ?? []).map(a => [accountKey(a), a]));
      const accounts: LolAccount[] = [];
      // Q6: every account new to the channel must have been seen live first.
      const proofs = new Map(parsed.accounts.filter(a => !known.has(accountKey(a)) && this.deps.verificationSecret).map(a => [accountKey(a), this.verified(a.verification, parsed.channel, a)]));
      for (const account of parsed.accounts) {
        const previous = known.get(accountKey(account));
        if (previous) { accounts.push(previous); continue; }
        const proof = proofs.get(accountKey(account));
        const profile = this.deps.profiles ? await this.deps.profiles.profile(parseRiotId(account.riotId), account.region) : undefined;
        accounts.push({ riotId: profile?.riotId ?? account.riotId, region: account.region, ...(profile ? { profile: { level: profile.level, iconUrl: profile.iconUrl, ranks: profile.ranks } } : {}),
          ...(proof ? { verified: { at: iso(this.now()), gameId: proof.gameId, champion: proof.champion } } : {}) });
      }
      this.state.links[parsed.channel] = {
        channel: parsed.channel,
        ...(parsed.displayName ?? existing?.displayName ? { displayName: parsed.displayName ?? existing?.displayName } : {}),
        accounts,
        autoOpen: parsed.autoOpen ?? existing?.autoOpen ?? true,
        windowSeconds: parsed.windowSeconds ?? existing?.windowSeconds ?? DEFAULT_WINDOW_SECONDS,
        queues: parsed.queues ?? existing?.queues ?? [...DEFAULT_LOL_QUEUES],
        linkedAt: existing?.linkedAt ?? iso(this.now()),
        ...(round ? { round } : {}),
        history: existing?.history ?? [],
        live: existing?.live.filter(l => accounts.some(a => a.riotId === l.riotId)) ?? [],
      };
      await this.save();
      return structuredClone(this.state.links[parsed.channel]);
    });
  }

  async setAutoOpen(channel: string, autoOpen: boolean) {
    return this.serial(async () => {
      const link = this.required(channel);
      link.autoOpen = autoOpen;
      await this.save();
      return structuredClone(link);
    });
  }

  async unlink(channel: string) {
    return this.serial(async () => {
      const link = this.state.links[channel.toLowerCase()];
      if (!link) return false;
      if (!terminal(link.round)) {
        // Refund the market in progress instead of leaving it orphaned.
        finish(link.round!, this.now(), 'CANCELED', 'El operador desvinculó el canal.');
        for (const prediction of predictionsFor(link, link.round!)) await this.deps.publish(prediction);
      }
      delete this.state.links[link.channel];
      await this.save();
      return true;
    });
  }

  /** Operator controls: open a market now, close its bets, or cancel it with a refund. */
  async operate(channel: string, action: OperatorAction) {
    return this.serial(async () => {
      const link = this.required(channel);
      const nowMs = this.now();
      const next: LolLink = structuredClone(link);
      if (action === 'open') {
        if (!terminal(next.round)) throw new Error('Ya hay un mercado en curso para este canal.');
        // A fresh check: a game already in progress would only be refunded later.
        const playing = (await observe(next, this.deps)).find(o => o.status?.inGame);
        if (playing) throw new Error(`${playing.account.riotId} está en partida. Abrí el mercado cuando termine.`);
        archive(next);
        next.round = await openRound(next, this.deps, nowMs, 'operator');
      } else {
        const round = next.round;
        if (terminal(round)) throw new Error('No hay un mercado en curso para este canal.');
        if (action === 'lock') {
          if (round!.status !== 'ACTIVE') throw new Error('Las apuestas ya están cerradas.');
          Object.assign(round!, { status: 'LOCKED', lockedAt: iso(nowMs), closedBy: 'operator' });
        } else finish(round!, nowMs, 'CANCELED', 'Cancelado por el operador: se devuelven todas las apuestas.');
      }
      for (const prediction of predictionsFor(next, next.round!)) await this.deps.publish(prediction);
      this.state.links[next.channel] = next;
      await this.save();
      return structuredClone(next);
    });
  }

  /** Advances every linked channel once. Concurrent calls share the same run. */
  tick() {
    this.ticking ??= (async () => {
      // One queue entry per channel, so operator actions interleave instead of waiting a full cycle.
      for (const channel of Object.keys(this.state.links)) await this.serial(() => this.step(channel));
    })().finally(() => { this.ticking = undefined; });
    return this.ticking;
  }

  private async step(channel: string) {
    const before = this.state.links[channel];
    if (!before) return; // unlinked meanwhile
    try {
      // One stuck request must never freeze the other channels. `advance` works on a
      // copy, and publishing is idempotent, so an abandoned step is simply retried.
      const after = await withDeadline(this.deps.deadlineMs ?? LINK_DEADLINE_MS, channel, async () => {
        const next = await advance(before, this.deps, this.now());
        // Publish before persisting: a failed publish retries the same transition next tick.
        if (next.round) for (const prediction of predictionsFor(next, next.round)) await this.deps.publish(prediction);
        return next;
      });
      this.state.links[channel] = after;
    } catch (error) {
      if (error instanceof DeadlineError) console.error(`LoL: ${error.message}`);
      this.state.links[channel] = { ...before, lastError: (error as Error).message };
    }
    await this.save();
  }
}
