import { CoinGeckoClient, type CoinGeckoRequest } from '../coingecko/client.js';
import { coingeckoConfig } from '../coingecko/config.js';
import { tradingBudget, type TradingBudget } from './trading-budget.js';
import { FIVE_MINUTES_MS, pointAt } from '../trading/stats.js';
import type {
  PricePoint, TradingAsset, TradingCancelReason, TradingDataSource, TradingDecision, TradingEvidence, TradingReference, TradingRule, TradingSide, TradingTemplate,
} from '../trading/types.js';
import { describeError } from './lol-creation.js';
import type { Database } from './database.js';

const MINUTE_MS = 60_000;
/** How long after a window ends its last point is read: CoinGecko publishes a 5-minute point about 2-4 minutes late. */
export const DATA_DELAY_MS: Record<TradingDataSource, number> = { coingecko_market_chart: 6 * MINUTE_MS, onchain_pool_ohlcv: 2 * MINUTE_MS };
/** A start or end point still missing this long after the window ends cancels the market. A missing candle is never filled in. */
export const MISSING_POINT_GRACE_MS = 30 * MINUTE_MS;
/**
 * A source that keeps failing (down, erroring, not configured) cancels the market once it has failed at least
 * `MIN_SOURCE_FAILURES` times over this long, counted from its first failure. Rate limits (CoinGecko's 429 or the
 * client's own limit) and calls the client held back never count: the data is there, it just has to wait.
 */
export const DATA_UNAVAILABLE_GRACE_MS = 2 * 60 * MINUTE_MS;
export const MIN_SOURCE_FAILURES = 5;
const POLL_MS = MINUTE_MS;
/** The optional start price is tried at most once every 30 s per window, and a pass never makes more than 5 requests. */
/** A window without data is tried again after this long, and every later attempt doubles it up to the maximum. */
export const REFERENCE_RETRY_MS = 30_000;
const REFERENCE_MAX_RETRY_MS = 8 * MINUTE_MS;
const MAX_REFERENCE_REQUESTS = 5;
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
  /** Source failures counted so far (this one included) and the time of the first, epoch ms. */
  sourceFailures: { count: number; since: number | null };
};

type SeriesRequest = CoinGeckoRequest & { url?: string; plan?: string };
export type TradingSeries =
  | { ok: true; points: PricePoint[]; request: SeriesRequest; fetchedAt: string }
  | { ok: false; reason: string; request: SeriesRequest; counts: boolean };

/** For reading only: rules compare the exact change. */
export const roundChange = (start: number, end: number) => Math.round(((end - start) / start) * 100 * 1e6) / 1e6;
const changePct = (start: number, end: number) => ((end - start) / start) * 100;
/** Floating-point noise in the change, in percentage points: far below any real difference (0.2099996% still loses to 0.21%). */
const CHANGE_EPSILON_PP = 1e-9;

/** Outcome '0' is yes, '1' is no. */
export const winnerOf = (side: TradingSide) => (side === 'yes' ? '0' : '1');

function holds(rule: TradingRule, start: number, end: number, threshold: number | null) {
  if (rule === 'close_above_open') return end > start;
  if (rule === 'close_below_open') return end < start;
  return threshold !== null && Math.abs(changePct(start, end)) >= threshold - CHANGE_EPSILON_PP;
}

const usable = (point: PricePoint | 'missing'): point is PricePoint => point !== 'missing' && Number.isFinite(point.price) && point.price > 0;

/**
 * The pure decision table. It never decides before the window ends plus the data delay. The start and end
 * points are the ones at exactly `windowStart` and `windowEnd`; a neighbour is never used. "Up" is strictly
 * greater (equal is No) and "moves Y%" is |change| >= Y, on the exact change. A point still missing 30 minutes
 * after the window ends cancels the market so bets are refunded, and so does a source that failed at least
 * `MIN_SOURCE_FAILURES` times over 2 hours from its first failure (rate limits never count).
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
    const { count, since } = market.sourceFailures;
    if (!series.counts || since === null || count < MIN_SOURCE_FAILURES || now - since < DATA_UNAVAILABLE_GRACE_MS) return { phase: 'pending', reason: 'data_delayed' };
    return cancel('data_unavailable', { request: series.request, points: [], sourceError: series.reason, sourceFailures: { count, since: new Date(since).toISOString() } });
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

/**
 * The start price of a window from a series, in the evidence's format, or null while the source has not published
 * it. `request` is the window's own request (what the evidence records), never the reference read's shorter one.
 */
export function referenceOf(series: TradingSeries, windowStart: number, request: TradingEvidence['request']): TradingReference | null {
  if (!series.ok) return null;
  const point = pointAt(series.points, windowStart);
  return usable(point) ? { ...point, request, fetchedAt: series.fetchedAt } : null;
}

/** The request the resolution makes for a window: its endpoint and parameters only, without the key or the URL. */
export function windowRequest(resolved: TradingSeries): TradingEvidence['request'] {
  const { endpoint, params } = resolved.request;
  return { endpoint, params, ...(resolved.request.url === undefined ? {} : { url: resolved.request.url }), ...(resolved.request.plan === undefined ? {} : { plan: resolved.request.plan }) };
}

export type TradingResolutionSources = { coingecko: Pick<CoinGeckoClient, 'marketChartRange' | 'poolOhlcvMinute' | 'requestUrl' | 'plan'> };

type Fetched = Awaited<ReturnType<CoinGeckoClient['marketChartRange']>>;
/** Where a request went, for the evidence. A failure counts against the source only when CoinGecko was reached and did not rate limit. */
function seriesOf(sources: TradingResolutionSources, result: Fetched | Awaited<ReturnType<CoinGeckoClient['poolOhlcvMinute']>>, points: () => PricePoint[]): TradingSeries {
  const request = { ...result.request, url: sources.coingecko.requestUrl(result.request), plan: sources.coingecko.plan };
  if (!result.ok) return { ok: false, reason: result.reason, request, counts: !result.local && result.reason !== 'rate_limited' };
  return { ok: true, points: points(), request, fetchedAt: result.fetchedAt };
}

/**
 * Reads the start and end prices of a window from history, never from a "current price": CoinGecko's
 * 5-minute aggregated series for a coin, or the close of the 1-minute candles of the reference pool for a
 * Solana token (the candle ending at a timestamp carries the price at that timestamp).
 */
export async function fetchWindowSeries(sources: TradingResolutionSources, asset: TradingAsset, windowStart: number, windowEnd: number): Promise<TradingSeries> {
  if (asset.kind === 'coin') {
    const result = await sources.coingecko.marketChartRange(asset.coingeckoId, windowStart - FIVE_MINUTES_MS, windowEnd + FIVE_MINUTES_MS);
    return seriesOf(sources, result, () => (result.ok ? result.data : []));
  }
  const minutes = Math.round((windowEnd - windowStart) / MINUTE_MS);
  const result = await sources.coingecko.poolOhlcvMinute(asset.pool, { aggregate: 1, beforeTimestamp: windowEnd / 1000 + 60, limit: minutes + 10, token: asset.mint });
  return seriesOf(sources, result, () => (result.ok ? result.data.map(candle => ({ at: candle.at + MINUTE_MS, price: candle.close, source: 'onchain_pool_ohlcv' as const })) : []));
}

const referenceKey = (market: { asset: TradingAsset; window_start: Date; window_end: Date; data_source: TradingDataSource }) =>
  JSON.stringify([market.asset, market.window_start.getTime(), market.window_end.getTime(), market.data_source]);

type ReferenceRow = { broadcaster: string; prediction: string; asset: TradingAsset; window_start: Date; window_end: Date; data_source: TradingDataSource; closes_at: Date };
const MIN_DATA_DELAY_MS = Math.min(...Object.values(DATA_DELAY_MS)), MAX_DATA_DELAY_MS = Math.max(...Object.values(DATA_DELAY_MS));

type PendingRow = {
  broadcaster: string; prediction: string; login: string; asset: TradingAsset; template: TradingTemplate; rule: TradingRule;
  window_start: Date; window_end: Date; threshold: string | null; data_source: TradingDataSource; closes_at: Date;
  source_failures: number; first_source_failure_at: Date | null;
};

/**
 * Decides automatic trading markets once their window is over and writes the result like `LolResolution`:
 * `phase/winner/source='trading'` on the market and the evidence on its row. Settlement and payouts stay
 * with the workers that already exist.
 */
export class TradingResolution {
  private lastPoll = -Infinity;
  private readonly sources: TradingResolutionSources;
  private readonly references: TradingResolutionSources;
  private readonly now: () => number;
  private readonly referenceTried = new Map<string, number>();
  private readonly referenceAttempts = new Map<string, number>();
  private pendingResolutionCount: number | null = null;
  /** Striped: a due market resolved as soon as it is queried takes its place on the spot, whether or not the reference went first. */
  private resolvedAt = -Infinity;
  private readonly budget: TradingBudget;
  private readonly budgetSize: number;
  private readonly logged = new Map<string, string>();

  /**
   * `references` reads the optional start price through its own client, so its calls never take one of the
   * resolution's calls or inherit a waiting period it caused. It keeps the same key, plan and endpoint. Pass an
   * explicit `coinGecko` to keep the resolution's stub as the one client for both (tests).
   */
  constructor(private readonly database: Database, sources: Partial<TradingResolutionSources> = {}, options: { now?: () => number; coinGecko?: CoinGeckoClient; budget?: TradingBudget; budgetSize?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.budget = options.budget ?? tradingBudget({ rpm: coingeckoConfig(process.env).rpm, now: this.now });
    this.budgetSize = options.budgetSize ?? coingeckoConfig(process.env).rpm;
    // With a budget, both clients keep their own limit and also ask it for a place; the reference client only
    // sends when it answers yes, so a full minute or a limit never reaches CoinGecko from it.
    this.sources = { coingecko: sources.coingecko ?? new CoinGeckoClient({ ...(options.budget ? { quota: [() => options.budget!.take('main')], settled: [answer => options.budget!.settled(answer)] } : {}) }) };
    this.references = { coingecko: options.coinGecko ?? new CoinGeckoClient({ config: coingeckoConfig(process.env), ...(options.now ? { now: options.now } : {}), quota: [() => this.budget.take('optional')], settled: [answer => this.budget.settled(answer)] }) };
  }

  async tick(canRun: () => Promise<boolean>) {
    if (this.now() - this.lastPoll < POLL_MS) return;
    this.lastPoll = this.now();
    // Resolution first, always: it takes the places it needs before the optional read sees the minute.
    await this.resolvePending(canRun);
    await this.recordReferences().catch(error => this.referenceError(error));
    this.pendingResolutionCount = null;
  }

  /** One pass over every market whose window is over; the worker calls it through `tick`, once a minute. */
  async resolvePending(canRun: () => Promise<boolean> = async () => true) {
    const now = this.now();
    const { rows } = await this.database.query<PendingRow>(`SELECT r.broadcaster,r.prediction,r.login,r.asset,r.template,r.rule,r.window_start,r.window_end,r.threshold,r.data_source,r.source_failures,r.first_source_failure_at,m.closes_at
     FROM plot_private.trading_market_resolution r JOIN plot_private.plot_twitch_markets m USING(namespace,broadcaster,prediction)
     WHERE r.namespace=$1 AND r.evidence IS NULL AND r.window_end<=$2 AND m.phase IN ('open','locked') AND m.chain_settled_at IS NULL AND m.timeout_at>$2
     ORDER BY r.window_end LIMIT ${MAX_PER_TICK}`, [this.database.namespace, new Date(now)]);
    // The optional work knows how many resolution requests can still land inside the budget's minute.
    this.pendingResolutionCount = rows.filter(market => now >= market.window_end.getTime() + DATA_DELAY_MS[market.data_source] && market.window_start.getTime() > market.closes_at.getTime()).length;
    // Markets of the same asset, both ends and source share one request: what one market's evidence asked for.
    const fetched = new Map<string, Promise<TradingSeries>>();
    const decisions: { market: PendingRow; decision: TradingDecision }[] = [];
    for (const market of rows) {
      if (!await canRun()) return decisions;
      const rule = toRule(market);
      if (now < rule.windowEnd + DATA_DELAY_MS[rule.source] && rule.windowStart > rule.closesAt) continue;
      try {
        const key = JSON.stringify([rule.asset, rule.windowStart, rule.windowEnd, rule.source]);
        const series = fetched.get(key) ?? fetchWindowSeries(this.sources, rule.asset, rule.windowStart, rule.windowEnd);
        fetched.set(key, series);
        const answer = await series;
        if (!answer.ok && answer.counts) rule.sourceFailures = await this.recordFailure(market);
        else if (answer.ok && rule.sourceFailures.count) rule.sourceFailures = await this.clearFailures(market);
        const decision = decideTradingMarket(rule, answer, this.now());
        if (decision.phase === 'pending') continue;
        if (await canRun() && await this.save(market, decision)) {
          decisions.push({ market, decision });
          this.resolvedAt = this.now();
        }
        this.logged.delete(market.prediction);
      } catch (error) {
        const cause = describeError(error), key = `${cause.errorType}:${cause.message}`;
        if (this.logged.get(market.prediction) !== key) console.error(JSON.stringify({ event: 'trading_resolution_failed', prediction: market.prediction, ...cause }));
        this.logged.set(market.prediction, key);
      }
    }
    return decisions;
  }

  /**
   * Reads the start price of each running window once the source can have published it (from `window_start`
   * plus the data delay until the resolution takes over at `window_end` plus the delay), with exactly the
   * request the resolution makes for that window, and stores it once so the API shows it during the window.
   * It only runs while the shared budget has a place to spare beyond the ones the windows ending this minute
   * need (at least one): a full minute, a rate limit or a backoff skips it, never delays a decision. A window
   * without data backs off (30 s, then 1, 2, 4 and at most 8 min) and rotates to the end of the list, so it
   * never keeps the ones behind it waiting.
   */
  async recordReferences() {
    const now = this.now();
    // Without a resolution pass this minute (it only runs once a minute), one place is always kept.
    const pending = this.pendingResolutionCount ?? 0;
    // Window ends are on 5-minute marks: every window about to resolve sends within this minute, so its place is
    // kept, plus at least one for a market that becomes due now.
    // Resolution always keeps a reserve of at least one place. A due market resolved as soon as it is queried takes
    // its place on the spot, so after that one the minute only has to keep this window's own.
    const canSend = () => this.budget.sent() < this.budgetSize - Math.max(0, Math.max(1, pending) - (this.resolvedAt >= now - POLL_MS ? 1 : 0));
    const { rows } = await this.database.query<ReferenceRow>(`SELECT r.broadcaster,r.prediction,r.asset,r.window_start,r.window_end,r.data_source,m.closes_at
     FROM plot_private.trading_market_resolution r JOIN plot_private.plot_twitch_markets m USING(namespace,broadcaster,prediction)
     WHERE r.namespace=$1 AND r.reference IS NULL AND r.evidence IS NULL AND r.window_start<=$2 AND r.window_end>$3 AND m.phase IN ('open','locked') AND m.chain_settled_at IS NULL
     ORDER BY r.window_start LIMIT ${MAX_PER_TICK}`, [this.database.namespace, new Date(now - MIN_DATA_DELAY_MS), new Date(now - MAX_DATA_DELAY_MS)]);
    const fetched = new Map<string, Promise<TradingSeries>>();
    const recorded: { prediction: string; reference: TradingReference }[] = [];
    const eligible = rows.filter(market => {
      const windowStart = market.window_start.getTime(), delay = DATA_DELAY_MS[market.data_source];
      if (now < windowStart + delay || now >= market.window_end.getTime() + delay || windowStart <= market.closes_at.getTime()) return false;
      const backoff = this.referenceTried.get(referenceKey(market));
      return backoff === undefined || now >= backoff;
    });
    // The windows tried longest ago come first: one without data never keeps the rest waiting.
    eligible.sort((a, b) => this.referenceTried.get(referenceKey(a)) !== undefined && this.referenceTried.get(referenceKey(b)) !== undefined
      ? this.referenceTried.get(referenceKey(a))! - this.referenceTried.get(referenceKey(b))!
      : this.referenceTried.has(referenceKey(a)) === this.referenceTried.has(referenceKey(b)) ? 0 : this.referenceTried.has(referenceKey(a)) ? 1 : -1);
    let requests = 0;
    for (const market of eligible) {
      const windowStart = market.window_start.getTime(), key = referenceKey(market);
      if (requests >= MAX_REFERENCE_REQUESTS || !canSend()) break;
      try {
        if (!fetched.has(key)) {
          requests++;
          const sent = this.budget.sent();
          fetched.set(key, fetchWindowSeries(this.references, market.asset, windowStart, market.window_end.getTime()));
          // Refused by the reserve: no request went out, so the next window may still get a place.
          if (this.budget.sent() === sent) requests--;
        }
        const answered = await fetched.get(key)!;
        const reference = referenceOf(answered, windowStart, windowRequest(answered));
        if (!reference) {
          this.referenceBackoff(key);
          continue;
        }
        const updated = await this.database.query('UPDATE plot_private.trading_market_resolution SET reference=$4::jsonb WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND reference IS NULL AND evidence IS NULL',
          [this.database.namespace, market.broadcaster, market.prediction, JSON.stringify(reference)]);
        if (updated.rowCount) recorded.push({ prediction: market.prediction, reference });
        this.referenceTried.delete(key);
      } catch (error) {
        this.referenceError(error);
      }
    }
    return recorded;
  }

  /** A window that had no point yet waits 30 s, then 1, 2, 4 and at most 8 minutes. */
  private referenceBackoff(key: string) {
    const tries = (this.referenceAttempts.get(key) ?? 0) + 1;
    this.referenceAttempts.set(key, tries);
    this.referenceTried.set(key, this.now() + Math.min(REFERENCE_RETRY_MS * 2 ** (tries - 1), REFERENCE_MAX_RETRY_MS));
    if (this.referenceAttempts.size > MAX_PER_TICK * 4) this.referenceAttempts.delete(this.referenceAttempts.keys().next().value!);
  }

  private referenceError(error: unknown) {
    console.error(JSON.stringify({ event: 'trading_reference_failed', ...describeError(error) }));
  }

  private async recordFailure(market: PendingRow) {
    const { rows } = await this.database.query<{ source_failures: number; first_source_failure_at: Date }>(`UPDATE plot_private.trading_market_resolution
     SET source_failures=source_failures+1,first_source_failure_at=COALESCE(first_source_failure_at,$4)
     WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 RETURNING source_failures,first_source_failure_at`,
    [this.database.namespace, market.broadcaster, market.prediction, new Date(this.now())]);
    return { count: rows[0].source_failures, since: rows[0].first_source_failure_at.getTime() };
  }

  /** The source answered: an earlier run of failures no longer counts. */
  private async clearFailures(market: PendingRow) {
    await this.database.query('UPDATE plot_private.trading_market_resolution SET source_failures=0,first_source_failure_at=NULL WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',
      [this.database.namespace, market.broadcaster, market.prediction]);
    return { count: 0, since: null };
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
  thresholdPct: number | null; source: TradingDataSource; evidence: TradingEvidence | null; reference?: TradingReference | null;
};

/**
 * What the public market API shows about a trading market: the question's rule and window while it is open,
 * the reference (start) price once the source published it, and the evidence (request without key, both points
 * with their timestamps, fetchedAt, rule) once decided. A decided market takes its reference from the evidence.
 */
export function publicTrading(stored: StoredTrading, options: { trading?: boolean } = {}) {
  const windowStart = new Date(stored.windowStart).getTime();
  const decidedStart = stored.evidence?.points.find(point => point.at === windowStart);
  const decidedReference = decidedStart && stored.evidence ? { ...decidedStart, request: stored.evidence.request, fetchedAt: stored.evidence.fetchedAt ?? stored.evidence.decidedAt } : null;
  return {
    asset: stored.asset, template: stored.template, rule: stored.rule,
    windowStart: new Date(stored.windowStart).toISOString(), windowEnd: new Date(stored.windowEnd).toISOString(),
    thresholdPct: stored.thresholdPct === null ? null : Number(stored.thresholdPct), source: stored.source, evidence: stored.evidence,
  reference: options.trading === false ? null : decidedReference ?? stored.reference ?? null,
  };
}

function toRule(row: PendingRow): TradingMarketRule {
  return {
    asset: row.asset, template: row.template, rule: row.rule, source: row.data_source,
    windowStart: row.window_start.getTime(), windowEnd: row.window_end.getTime(), closesAt: row.closes_at.getTime(),
    threshold: row.threshold === null ? null : Number(row.threshold),
    sourceFailures: { count: row.source_failures, since: row.first_source_failure_at?.getTime() ?? null },
  };
}
