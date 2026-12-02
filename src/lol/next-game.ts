import type { LolMatch } from './opgg-mcp.js';

/**
 * "Will the streamer win their next game?" resolved from post-game match history.
 *
 * There is no live signal, so the market defines the game by time:
 * - Bets are accepted between `openedAt` and `closesAt`.
 * - The target is the first eligible game started at or after `closesAt` and
 *   before `startBy` (start = OP.GG end time minus game length).
 * - An eligible game started while bets were open voids the market, because
 *   bettors could have seen the draft or the start of the game.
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
/** Longest game plus indexing delay we wait for after `startBy`. */
export const RESULT_GRACE_MS = 90 * 60_000;

export type NextGameDecision =
  | { status: 'pending'; reason: 'waiting_for_game' }
  | { status: 'resolved'; outcome: 'win' | 'lose'; match: LolMatch }
  | { status: 'void'; reason: 'started_while_open' | 'remake' | 'unknown_result' | 'no_game' | 'result_missing'; match?: LolMatch };

export function decideNextGame(market: NextGameMarket, matches: readonly LolMatch[], now: Date): NextGameDecision {
  if (!(market.openedAt < market.closesAt && market.closesAt < market.startBy)) throw new Error('Ventanas del mercado inválidas.');
  const queues = new Set(market.queues ?? DEFAULT_QUEUES);
  const first = matches
    .filter(match => queues.has(match.gameType) && match.startedAt >= market.openedAt)
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())[0];

  if (first && first.startedAt < market.closesAt) return { status: 'void', reason: 'started_while_open', match: first };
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
