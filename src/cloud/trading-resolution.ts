import { CoinGeckoClient, type CoinGeckoRequest } from '../coingecko/client.js';
import { FIVE_MINUTES_MS, pointAt } from '../trading/stats.js';
import type {
  PricePoint, TradingAsset, TradingCancelReason, TradingDataSource, TradingDecision, TradingEvidence, TradingRule, TradingSide, TradingTemplate,
} from '../trading/types.js';
import { describeError } from './lol-creation.js';
import type { Database } from './database.js';

const MINUTE_MS = 60_000;
/** How long after a window ends its last point is read: CoinGecko publishes a 5-minute point about 2-4 minutes late. */
export const DATA_DELAY_MS: Record<TradingDataSource, number> = { coingecko_market_chart: 6 * MINUTE_MS, onchain_pool_ohlcv: 2 * MINUTE_MS };
/** A start or end point still missing this long after the window ends cancels the market. A missing candle is never filled in. */
export const MISSING_POINT_GRACE_MS = 30 * MINUTE_MS;
/** A source that keeps failing (down, rate limited, not configured) cancels the market this long after the window ends. */
export const DATA_UNAVAILABLE_GRACE_MS = 2 * 60 * MINUTE_MS;
const POLL_MS = MINUTE_MS;
const MAX_PER_TICK = 50;

/** What `decideTradingMarket` needs to know about a market; `threshold` is a percent, only for 'move'. */
export type TradingMarketRule = {
  asset: TradingAsset;
  template: TradingTemplate;
  rule: TradingRule;
  windowStart: number;
  windowEnd: number;
  closesAt: number;
  threshold: number | null;
  source: TradingDataSource;
};

export type TradingSeries =
  | { ok: true; points: PricePoint[]; request: CoinGeckoRequest; fetchedAt: string }
  | { ok: false; reason: string; request: CoinGeckoRequest };

export const roundChange = (start: number, end: number) => Math.round(((end - start) / start) * 100 * 1e6) / 1e6;

/** Outcome '0' is yes, '1' is no. */
export const winnerOf = (side: TradingSide) => (side === 'yes' ? '0' : '1');

function holds(rule: TradingRule, start: number, end: number, threshold: number | null) {
  if (rule === 'close_above_open') return end > start;
  if (rule === 'close_below_open') return end < start;
  return threshold !== null && Math.abs(roundChange(start, end)) >= threshold;
}

const usable = (point: PricePoint | 'missing'): point is PricePoint => point !== 'missing' && Number.isFinite(point.price) && point.price > 0;

/**
 * The pure decision table. It never decides before the window ends plus the data delay. The start and end
 * points are the ones at exactly `windowStart` and `windowEnd`; a neighbour is never used. "Up" is strictly
 * greater (equal is No) and "moves Y%" is |change| >= Y. A point still missing 30 minutes after the window
 * ends, or a source that has not answered for 2 hours, cancels the market so bets are refunded.
 */
export function decideTradingMarket(market: TradingMarketRule, series: TradingSeries | null, now: number): TradingDecision {
  if (now < market.windowEnd) return { phase: 'pending', reason: 'window_open' };
  const base = {
    template: market.template, rule: market.rule, window: { start: market.windowStart, end: market.windowEnd },
    source: market.source, asset: market.asset, decidedAt: new Date(now).toISOString(),
    ...(market.threshold === null ? {} : { thresholdPct: market.threshold }),
  };
  const cancel = (reason: TradingCancelReason, extra: Partial<TradingEvidence> & Pick<TradingEvidence, 'request' | 'points'>): TradingDecision =>
    ({ phase: 'canceled', reason, evidence: { ...base, ...extra, cancelReason: reason } });
  if (market.windowStart <= market.closesAt || market.windowStart % FIVE_MINUTES_MS || market.windowEnd % FIVE_MINUTES_MS) {
    return cancel('invalid_window', { request: series?.request ?? { endpoint: '', params: {} }, points: [] });
  }
  if (now < market.windowEnd + DATA_DELAY_MS[market.source] || series === null) return { phase: 'pending', reason: 'data_delayed' };
  if (!series.ok) {
    if (now < market.windowEnd + DATA_UNAVAILABLE_GRACE_MS) return { phase: 'pending', reason: 'data_delayed' };
    return cancel('data_unavailable', { request: series.request, points: [], sourceError: series.reason });
  }
  const start = pointAt(series.points, market.windowStart), end = pointAt(series.points, market.windowEnd);
  const found = [start, end].filter(usable);
  const observed = { request: series.request, fetchedAt: series.fetchedAt, points: found };
  if (!usable(start) || !usable(end)) {
    if (now < market.windowEnd + MISSING_POINT_GRACE_MS) return { phase: 'pending', reason: 'data_delayed' };
    return cancel('missing_point', observed);
  }
  const side: TradingSide = holds(market.rule, start.price, end.price, market.threshold) ? 'yes' : 'no';
  return { phase: 'resolved', winner: side, evidence: { ...base, ...observed, changePct: roundChange(start.price, end.price), side } };
}

export type TradingResolutionSources = { coingecko: Pick<CoinGeckoClient, 'marketChartRange' | 'poolOhlcvMinute'> };

/**
 * Reads the start and end prices of a window from history, never from a "current price": CoinGecko's
 * 5-minute aggregated series for a coin, or the close of the 1-minute candles of the reference pool for a
 * Solana token (the candle ending at a timestamp carries the price at that timestamp).
 */
export async function fetchWindowSeries(sources: TradingResolutionSources, asset: TradingAsset, windowStart: number, windowEnd: number): Promise<TradingSeries> {
  if (asset.kind === 'coin') {
    const result = await sources.coingecko.marketChartRange(asset.coingeckoId, windowStart - FIVE_MINUTES_MS, windowEnd + FIVE_MINUTES_MS);
    return result.ok ? { ok: true, points: result.data, request: result.request, fetchedAt: result.fetchedAt } : { ok: false, reason: result.reason, request: result.request };
  }
  const minutes = Math.round((windowEnd - windowStart) / MINUTE_MS);
  const result = await sources.coingecko.poolOhlcvMinute(asset.pool, { aggregate: 1, beforeTimestamp: windowEnd / 1000 + 60, limit: minutes + 10, token: asset.mint });
  if (!result.ok) return { ok: false, reason: result.reason, request: result.request };
  const points = result.data.map(candle => ({ at: candle.at + MINUTE_MS, price: candle.close, source: 'onchain_pool_ohlcv' as const }));
  return { ok: true, points, request: result.request, fetchedAt: result.fetchedAt };
}

type PendingRow = {
  broadcaster: string; prediction: string; login: string; asset: TradingAsset; template: TradingTemplate; rule: TradingRule;
  window_start: Date; window_end: Date; threshold: string | null; data_source: TradingDataSource; closes_at: Date;
};

/**
 * Decides automatic trading markets once their window is over and writes the result like `LolResolution`:
 * `phase/winner/source='trading'` on the market and the evidence on its row. Settlement and payouts stay
 * with the workers that already exist.
 */
export class TradingResolution {
  private lastPoll = -Infinity;
  private readonly sources: TradingResolutionSources;
  private readonly now: () => number;
  private readonly logged = new Map<string, string>();

  constructor(private readonly database: Database, sources: Partial<TradingResolutionSources> = {}, options: { now?: () => number } = {}) {
    this.sources = { coingecko: sources.coingecko ?? new CoinGeckoClient() };
    this.now = options.now ?? Date.now;
  }

  async tick(canRun: () => Promise<boolean>) {
    if (this.now() - this.lastPoll < POLL_MS) return;
    this.lastPoll = this.now();
    await this.resolvePending(canRun);
  }

  /** One pass over every market whose window is over; the worker calls it through `tick`, once a minute. */
  async resolvePending(canRun: () => Promise<boolean> = async () => true) {
    const now = this.now();
    const { rows } = await this.database.query<PendingRow>(`SELECT r.broadcaster,r.prediction,r.login,r.asset,r.template,r.rule,r.window_start,r.window_end,r.threshold,r.data_source,m.closes_at
     FROM plot_private.trading_market_resolution r JOIN plot_private.plot_twitch_markets m USING(namespace,broadcaster,prediction)
     WHERE r.namespace=$1 AND r.evidence IS NULL AND r.window_end<=$2 AND m.phase IN ('open','locked') AND m.chain_settled_at IS NULL AND m.timeout_at>$2
     ORDER BY r.window_end LIMIT ${MAX_PER_TICK}`, [this.database.namespace, new Date(now)]);
    // Markets of the same asset and window share one request.
    const fetched = new Map<string, Promise<TradingSeries>>();
    const decisions: { market: PendingRow; decision: TradingDecision }[] = [];
    for (const market of rows) {
      if (!await canRun()) return decisions;
      const rule = toRule(market);
      if (now < rule.windowEnd + DATA_DELAY_MS[rule.source] && rule.windowStart > rule.closesAt) continue;
      try {
        const key = JSON.stringify([rule.asset, rule.windowStart, rule.windowEnd]);
        const series = fetched.get(key) ?? fetchWindowSeries(this.sources, rule.asset, rule.windowStart, rule.windowEnd);
        fetched.set(key, series);
        const decision = decideTradingMarket(rule, await series, this.now());
        if (decision.phase === 'pending') continue;
        if (await canRun() && await this.save(market, decision)) decisions.push({ market, decision });
        this.logged.delete(market.prediction);
      } catch (error) {
        const cause = describeError(error), key = `${cause.errorType}:${cause.message}`;
        if (this.logged.get(market.prediction) !== key) console.error(JSON.stringify({ event: 'trading_resolution_failed', prediction: market.prediction, ...cause }));
        this.logged.set(market.prediction, key);
      }
    }
    return decisions;
  }

  /** Writes only while the market is still open or locked, never before its window ends, and only once. */
  private save(market: PendingRow, decision: Extract<TradingDecision, { phase: 'resolved' | 'canceled' }>) {
    const decidedAt = new Date(decision.evidence.decidedAt);
    return this.database.transaction(async () => {
      const updated = await this.database.query(`UPDATE plot_private.plot_twitch_markets m SET phase=$4,winner=$5,source='trading'
       FROM plot_private.trading_market_resolution r
       WHERE m.namespace=$1 AND m.broadcaster=$2 AND m.prediction=$3 AND r.namespace=m.namespace AND r.broadcaster=m.broadcaster AND r.prediction=m.prediction
        AND r.evidence IS NULL AND r.window_end<=$6 AND m.phase IN ('open','locked') AND m.chain_settled_at IS NULL AND m.timeout_at>$6
       RETURNING m.prediction`,
      [this.database.namespace, market.broadcaster, market.prediction, decision.phase, decision.phase === 'resolved' ? winnerOf(decision.winner) : null, decidedAt]);
      if (!updated.rowCount) return false;
      await this.database.query('UPDATE plot_private.trading_market_resolution SET evidence=$4::jsonb,decided_at=$5 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',
        [this.database.namespace, market.broadcaster, market.prediction, JSON.stringify(decision.evidence), decidedAt]);
      return true;
    });
  }
}

type StoredTrading = {
  asset: TradingAsset; template: TradingTemplate; rule: TradingRule; windowStart: string; windowEnd: string;
  thresholdPct: number | null; source: TradingDataSource; evidence: TradingEvidence | null;
};

/**
 * What the public market API shows about a trading market: the question's rule and window while it is open,
 * and the evidence (request without key, both points with their timestamps, fetchedAt, rule) once decided.
 */
export function publicTrading(stored: StoredTrading) {
  return {
    asset: stored.asset, template: stored.template, rule: stored.rule,
    windowStart: new Date(stored.windowStart).toISOString(), windowEnd: new Date(stored.windowEnd).toISOString(),
    thresholdPct: stored.thresholdPct === null ? null : Number(stored.thresholdPct), source: stored.source, evidence: stored.evidence,
  };
}

function toRule(row: PendingRow): TradingMarketRule {
  return {
    asset: row.asset, template: row.template, rule: row.rule, source: row.data_source,
    windowStart: row.window_start.getTime(), windowEnd: row.window_end.getTime(), closesAt: row.closes_at.getTime(),
    threshold: row.threshold === null ? null : Number(row.threshold),
  };
}
