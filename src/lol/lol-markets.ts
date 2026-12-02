/**
 * POC: automatic "Will <streamer> win their next game?" point markets for League of Legends.
 *
 * Each linked streamer (Twitch login + Riot ID) goes through rounds:
 *   1. idle   → when OP.GG says the player is NOT in a game, open a market (bets in points).
 *   2. open   → when OP.GG shows an eligible game that started after the market opened,
 *               close bets and remember the game id.
 *   3. locked → when that game appears in the match history, resolve WIN/LOSE.
 *               Remakes, missing results or games that cannot be tied to the market
 *               cancel the round and refund every bet.
 *
 * Markets are plain Twitch-shaped predictions handed to `Points.accept`, which already
 * handles bets, locking, payouts and refunds. Points only: no real money moves.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prediction } from '../prediction.js';
import { LOL_REGIONS, parseRiotId, type LolMatch, type LolRegion, type RiotId } from './opgg-mcp.js';
import type { LiveStatus } from './opgg-live.js';
import { REMAKE_MAX_SECONDS } from './next-game.js';

export const LOL_PREDICTION_PREFIX = 'lol-';
export const DEFAULT_LOL_QUEUES = ['SOLORANKED', 'FLEXRANKED'] as const;
export const DEFAULT_WINDOW_SECONDS = 1800;
/** After bets close without a game, wait this long for one to start before refunding. */
export const START_GRACE_MS = 15 * 60_000;
/** Longest game plus OP.GG indexing delay, counted from the game start. */
export const RESULT_GRACE_MS = 90 * 60_000;
/** Same game if the history start time is this close to the live start time (ids are compared first). */
const START_MATCH_TOLERANCE_MS = 3 * 60_000;
const WIN = 'win', LOSE = 'lose';

export const lolLinkInput = z.object({
  channel: z.string().regex(/^[a-zA-Z0-9_]{1,40}$/).transform(s => s.toLowerCase()),
  riotId: z.string().min(5).max(40),
  region: z.string().transform(s => s.toUpperCase()).pipe(z.enum(LOL_REGIONS as [LolRegion, ...LolRegion[]])),
  windowSeconds: z.number().int().min(60).max(1800).optional(),
  queues: z.array(z.string().regex(/^[A-Z_]{2,40}$/)).min(1).max(10).optional(),
});
export type LolLinkInput = z.input<typeof lolLinkInput>;

type RoundStatus = 'ACTIVE' | 'LOCKED' | 'RESOLVED' | 'CANCELED';
export type LolRound = {
  predictionId: string;
  createdAt: string;
  windowSeconds: number;
  status: RoundStatus;
  lockedAt?: string;
  endedAt?: string;
  gameId?: string;
  gameStartedAt?: string;
  winningOutcomeId?: string;
  reason?: string;
  result?: { champion: string; kills: number; deaths: number; assists: number; lengthSeconds: number };
};
export type LolLink = {
  channel: string;
  riotId: string;
  region: LolRegion;
  windowSeconds: number;
  queues: string[];
  linkedAt: string;
  round?: LolRound;
  history: LolRound[];
  live?: { inGame: boolean; gameType?: string; gameId?: string; startedAt?: string; checkedAt: string };
  lastError?: string;
};
type State = { version: 1; links: Record<string, LolLink> };

export type LolDeps = {
  live: { status(player: RiotId, region: LolRegion): Promise<LiveStatus> };
  history: { recentMatches(player: RiotId, region: LolRegion, limit?: number): Promise<LolMatch[]> };
  /** `Points.accept`: creates or advances the market. */
  publish(prediction: Prediction): Promise<unknown>;
  now?: () => number;
  /** Per-streamer step deadline; defaults to LINK_DEADLINE_MS. */
  deadlineMs?: number;
};

const iso = (ms: number) => new Date(ms).toISOString();
const terminal = (round?: LolRound) => !round || round.status === 'RESOLVED' || round.status === 'CANCELED';
export const isLolPrediction = (id: string) => id.startsWith(LOL_PREDICTION_PREFIX);

export function predictionFor(link: LolLink, round: LolRound): Prediction {
  const { gameName } = parseRiotId(link.riotId);
  return {
    id: round.predictionId,
    channel: link.channel,
    title: `¿${gameName} gana su próxima partida ranked de LoL?`,
    status: round.status,
    createdAt: round.createdAt,
    predictionWindowSeconds: round.windowSeconds,
    outcomes: [{ id: WIN, title: 'Gana' }, { id: LOSE, title: 'Pierde' }],
    lockedAt: round.lockedAt ?? null,
    endedAt: round.endedAt ?? null,
    winningOutcomeId: round.winningOutcomeId ?? null,
  };
}

/**
 * One step of the round state machine. Pure apart from reading OP.GG through `deps`:
 * returns the updated link; the caller persists it and publishes the prediction.
 */
export async function advance(link: LolLink, deps: Pick<LolDeps, 'live' | 'history'>, nowMs: number): Promise<LolLink> {
  const next: LolLink = structuredClone(link);
  const player = parseRiotId(next.riotId);
  const queues = new Set(next.queues);
  let live: LiveStatus | undefined;
  try {
    live = await deps.live.status(player, next.region);
    next.live = live.inGame
      ? { inGame: true, gameType: live.game.gameType, gameId: live.game.id, startedAt: live.game.startedAt.toISOString(), checkedAt: iso(nowMs) }
      : { inGame: false, checkedAt: iso(nowMs) };
    next.lastError = undefined;
  } catch (error) {
    // Unknown is never treated as "not in game": no market opens and no bets close on a guess.
    next.lastError = `Partida en vivo: ${(error as Error).message}`;
  }

  const finish = (round: LolRound, status: 'RESOLVED' | 'CANCELED', reason: string, extra: Partial<LolRound> = {}) => {
    Object.assign(round, { status, reason, endedAt: iso(nowMs), lockedAt: round.lockedAt ?? iso(nowMs) }, extra);
  };

  // 1. Idle: open a market only while we positively know the player is not in a game.
  if (terminal(next.round)) {
    if (next.round) { next.history = [next.round, ...next.history].slice(0, 20); next.round = undefined; }
    if (live && !live.inGame) {
      const createdAt = iso(nowMs);
      next.round = {
        predictionId: LOL_PREDICTION_PREFIX + createHash('sha256').update(`${next.channel}:${next.riotId}:${createdAt}`).digest('hex').slice(0, 24),
        createdAt,
        windowSeconds: next.windowSeconds,
        status: 'ACTIVE',
      };
    }
    return next;
  }

  const round = next.round!;
  const openedAt = Date.parse(round.createdAt);
  const closesAt = openedAt + round.windowSeconds * 1000;

  // 2. Waiting for the game: lock as soon as an eligible game is live.
  if (!round.gameId) {
    if (live?.inGame && queues.has(live.game.gameType)) {
      const started = live.game.startedAt.getTime();
      if (started < openedAt) { finish(round, 'CANCELED', 'La partida ya había empezado cuando se abrió el mercado.'); return next; }
      if (started >= closesAt + START_GRACE_MS) { finish(round, 'CANCELED', 'La partida empezó demasiado tarde.'); return next; }
      Object.assign(round, { gameId: live.game.id, gameStartedAt: live.game.startedAt.toISOString() });
      if (round.status === 'ACTIVE') { round.status = 'LOCKED'; round.lockedAt = iso(nowMs); }
      return next;
    }
    if (nowMs >= closesAt && round.status === 'ACTIVE') { round.status = 'LOCKED'; round.lockedAt = iso(closesAt); }
    if (nowMs >= closesAt + START_GRACE_MS) finish(round, 'CANCELED', 'No empezó ninguna partida ranked a tiempo.');
    return next;
  }

  // 3. Game tracked: wait until it leaves the live view, then read the final result.
  const gameStarted = Date.parse(round.gameStartedAt!);
  if (live?.inGame && live.game.id === round.gameId) return next;
  let matches: LolMatch[];
  try { matches = await deps.history.recentMatches(player, next.region, 10); }
  catch (error) { next.lastError = `Historial: ${(error as Error).message}`; matches = []; }
  const match = matches.find(m => m.id === round.gameId)
    ?? matches.find(m => queues.has(m.gameType) && Math.abs(m.startedAt.getTime() - gameStarted) <= START_MATCH_TOLERANCE_MS);
  if (match) {
    const result = { champion: match.champion, kills: match.kills, deaths: match.deaths, assists: match.assists, lengthSeconds: match.lengthSeconds };
    if (match.lengthSeconds < REMAKE_MAX_SECONDS) finish(round, 'CANCELED', 'La partida fue un remake.', { result });
    else if (match.result === 'WIN') finish(round, 'RESOLVED', 'Resultado confirmado por OP.GG.', { winningOutcomeId: WIN, result });
    else if (match.result === 'LOSE') finish(round, 'RESOLVED', 'Resultado confirmado por OP.GG.', { winningOutcomeId: LOSE, result });
    else finish(round, 'CANCELED', `Resultado no reconocido: ${match.result}.`, { result });
  } else if (nowMs >= gameStarted + RESULT_GRACE_MS) finish(round, 'CANCELED', 'OP.GG no publicó el resultado a tiempo.');
  return next;
}

/** Upper bound for one streamer's step (live check + history + publish). */
export const LINK_DEADLINE_MS = 45_000;
export class DeadlineError extends Error {}
async function withDeadline<T>(ms: number, label: string, task: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DeadlineError(`${label} tardó más de ${ms / 1000} s; se reintenta en el próximo ciclo.`)), ms); });
  try { return await Promise.race([task(), deadline]); } finally { clearTimeout(timer); }
}

export class LolMarkets {
  private state: State = { version: 1, links: {} };
  private queue: Promise<unknown> = Promise.resolve();
  private ticking?: Promise<void>;
  constructor(private readonly directory: string, private readonly deps: LolDeps) {}
  private get now() { return this.deps.now ?? Date.now; }
  private get file() { return `${this.directory}/lol-markets.json`; }

  async load() {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as State;
      if (parsed.version !== 1) throw new Error('Unsupported LoL markets database');
      this.state = parsed;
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

  links() { return Object.values(this.state.links).map(link => structuredClone(link)); }

  async link(input: LolLinkInput) {
    const parsed = lolLinkInput.parse(input);
    parseRiotId(parsed.riotId);
    return this.serial(async () => {
      const existing = this.state.links[parsed.channel];
      if (existing && !terminal(existing.round)) throw new Error('Ese canal tiene un mercado de LoL en curso; esperá a que termine.');
      if (!existing && Object.keys(this.state.links).length >= 20) throw new Error('Máximo 20 streamers de LoL en esta POC.');
      this.state.links[parsed.channel] = {
        channel: parsed.channel, riotId: parsed.riotId.trim(), region: parsed.region,
        windowSeconds: parsed.windowSeconds ?? DEFAULT_WINDOW_SECONDS, queues: parsed.queues ?? [...DEFAULT_LOL_QUEUES],
        linkedAt: iso(this.now()), history: existing?.history ?? [],
      };
      await this.save();
      return structuredClone(this.state.links[parsed.channel]);
    });
  }

  async unlink(channel: string) {
    return this.serial(async () => {
      const link = this.state.links[channel.toLowerCase()];
      if (!link) return false;
      if (!terminal(link.round)) {
        // Refund the market in progress instead of leaving it orphaned.
        Object.assign(link.round!, { status: 'CANCELED', reason: 'El streamer desvinculó su cuenta de LoL.', endedAt: iso(this.now()), lockedAt: link.round!.lockedAt ?? iso(this.now()) });
        await this.deps.publish(predictionFor(link, link.round!));
      }
      delete this.state.links[link.channel];
      await this.save();
      return true;
    });
  }

  /** Advances every linked streamer once. Concurrent calls share the same run. */
  tick() {
    this.ticking ??= this.serial(async () => {
      for (const channel of Object.keys(this.state.links)) {
        const before = this.state.links[channel];
        try {
          // One stuck request must never freeze the other streamers. `advance` works on a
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
      }
      await this.save();
    }).finally(() => { this.ticking = undefined; });
    return this.ticking;
  }
}
