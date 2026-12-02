/**
 * POC: "Will <streamer> win their next ranked game?" point markets for League of Legends.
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
 * Markets are Twitch-shaped predictions handed to `Points.accept`, which already handles
 * bets, locking, payouts and refunds. Points only: no real money moves.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prediction } from '../prediction.js';
import { LOL_REGIONS, parseRiotId, type LolMatch, type LolProfile, type LolRegion, type RiotId } from './opgg-mcp.js';
import type { LiveStatus } from './opgg-live.js';
import { REMAKE_MAX_SECONDS } from './next-game.js';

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
const WIN = 'win', LOSE = 'lose';

const regionInput = z.string().transform(s => s.toUpperCase()).pipe(z.enum(LOL_REGIONS as [LolRegion, ...LolRegion[]]));
export const lolAccountInput = z.object({ riotId: z.string().trim().min(5).max(40), region: regionInput });
export const lolLinkInput = z.object({
  channel: z.string().trim().regex(/^@?[a-zA-Z0-9_]{1,40}$/).transform(s => s.replace(/^@/, '').toLowerCase()),
  displayName: z.string().trim().min(1).max(60).optional(),
  accounts: z.array(lolAccountInput).min(1).max(MAX_ACCOUNTS_PER_CHANNEL),
  autoOpen: z.boolean().optional(),
  windowSeconds: z.number().int().min(60).max(1800).optional(),
  queues: z.array(z.string().regex(/^[A-Z_]{2,40}$/)).min(1).max(10).optional(),
});
export type LolLinkInput = z.input<typeof lolLinkInput>;
export type LolAccount = { riotId: string; region: LolRegion; profile?: Omit<LolProfile, 'riotId' | 'region'> };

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
};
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

export function predictionFor(link: LolLink, round: LolRound): Prediction {
  return {
    id: round.predictionId,
    channel: link.channel,
    title: `¿${link.displayName ?? link.channel} gana su próxima partida ranked de LoL?`,
    status: round.status,
    createdAt: round.createdAt,
    predictionWindowSeconds: round.windowSeconds,
    outcomes: [{ id: WIN, title: 'Gana' }, { id: LOSE, title: 'Pierde' }],
    lockedAt: round.lockedAt ?? null,
    endedAt: round.endedAt ?? null,
    winningOutcomeId: round.winningOutcomeId ?? null,
  };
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
    if (next.autoOpen && allOut) next.round = newRound(next, nowMs, 'auto');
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
      for (const account of parsed.accounts) {
        const previous = known.get(accountKey(account));
        if (previous) { accounts.push(previous); continue; }
        const profile = this.deps.profiles ? await this.deps.profiles.profile(parseRiotId(account.riotId), account.region) : undefined;
        accounts.push({ riotId: profile?.riotId ?? account.riotId, region: account.region, ...(profile ? { profile: { level: profile.level, iconUrl: profile.iconUrl, ranks: profile.ranks } } : {}) });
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
        await this.deps.publish(predictionFor(link, link.round!));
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
        next.round = newRound(next, nowMs, 'operator');
      } else {
        const round = next.round;
        if (terminal(round)) throw new Error('No hay un mercado en curso para este canal.');
        if (action === 'lock') {
          if (round!.status !== 'ACTIVE') throw new Error('Las apuestas ya están cerradas.');
          Object.assign(round!, { status: 'LOCKED', lockedAt: iso(nowMs), closedBy: 'operator' });
        } else finish(round!, nowMs, 'CANCELED', 'Cancelado por el operador: se devuelven todas las apuestas.');
      }
      await this.deps.publish(predictionFor(next, next.round!));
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
        if (next.round) await this.deps.publish(predictionFor(next, next.round));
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
