import type { LolMatch } from './opgg-mcp.js';

/**
 * "Will the streamer win their next game?" resolved from post-game match history.
 *
 * There is no live signal, so the market defines the game by time:
 * - Bets are accepted between `openedAt` and `closesAt`.
 * - The target is the first eligible game started no earlier than
 *   `BETTING_CLOSE_START_TOLERANCE_MS` before `closesAt`, and before `startBy`.
 * - OP.GG may index match history late, so we do not resolve before
 *   `OPGG_INDEX_GRACE_MS` after betting closes.
 * - If no game starts by `startBy`, or its result is still missing
 *   `RESULT_GRACE_MS` later, the market is voided and refunded.
 */
export type NextGameMarket = {
  openedAt: Date;
  closesAt: Date;
  startBy: Date;
  /** OP.GG queue labels that count. Defaults to ranked solo/duo and flex. */
  queues?: readonly string[];
};

export const DEFAULT_QUEUES = ['SOLORANKED', 'FLEXRANKED'] as const;
/** Games shorter than this are treated as remakes even if OP.GG reports WIN/LOSE. */
export const REMAKE_MAX_SECONDS = 300;
/** Accept up to five minutes of OP.GG start-time skew before betting closes. */
export const BETTING_CLOSE_START_TOLERANCE_MS = 5 * 60_000;
/** Let OP.GG index a completed match before attempting the first resolution. */
export const OPGG_INDEX_GRACE_MS = 5 * 60_000;
/** Longest game plus indexing delay we wait for after `startBy`. */
export const RESULT_GRACE_MS = 90 * 60_000;

export type NextGameDecision =
  | { status: 'pending'; reason: 'waiting_for_game' | 'waiting_for_opgg' }
  | { status: 'resolved'; outcome: 'win' | 'lose'; match: LolMatch }
  | { status: 'void'; reason: 'started_while_open' | 'remake' | 'unknown_result' | 'no_game' | 'result_missing'; match?: LolMatch };

export function decideNextGame(market: NextGameMarket, matches: readonly LolMatch[], now: Date): NextGameDecision {
  if (!(market.openedAt < market.closesAt && market.closesAt < market.startBy)) throw new Error('Ventanas del mercado inválidas.');
  const queues = new Set(market.queues ?? DEFAULT_QUEUES);
  const first = matches
    .filter(match => queues.has(match.gameType) && match.startedAt >= market.openedAt)
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())[0];

  if (first && first.startedAt < new Date(market.closesAt.getTime() - BETTING_CLOSE_START_TOLERANCE_MS)) return { status: 'void', reason: 'started_while_open', match: first };
  if (now.getTime() < market.closesAt.getTime() + OPGG_INDEX_GRACE_MS) return { status: 'pending', reason: 'waiting_for_opgg' };
  if (first && first.startedAt < market.startBy) {
    if (first.lengthSeconds < REMAKE_MAX_SECONDS) return { status: 'void', reason: 'remake', match: first };
    if (first.result === 'WIN') return { status: 'resolved', outcome: 'win', match: first };
    if (first.result === 'LOSE') return { status: 'resolved', outcome: 'lose', match: first };
    return { status: 'void', reason: 'unknown_result', match: first };
  }
  // The first eligible game started too late: nothing valid can appear any more.
  if (first) return { status: 'void', reason: 'no_game', match: first };
  // A game that started before `startBy` only shows up once it ends.
  if (now.getTime() >= market.startBy.getTime() + RESULT_GRACE_MS) return { status: 'void', reason: 'result_missing' };
  return { status: 'pending', reason: 'waiting_for_game' };
}
