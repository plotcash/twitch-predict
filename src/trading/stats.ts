import type { PoolStats, PricePoint, TradingWindow } from './types.js';

export const FIVE_MINUTES_MS = 300_000;

export const alignToFiveMinutes = (ms: number, direction: 'floor' | 'ceil' = 'floor') =>
  (direction === 'floor' ? Math.floor(ms / FIVE_MINUTES_MS) : Math.ceil(ms / FIVE_MINUTES_MS)) * FIVE_MINUTES_MS;

export const isAlignedWindow = (window: TradingWindow) =>
  Number.isSafeInteger(window.start) && Number.isSafeInteger(window.end)
  && window.start % FIVE_MINUTES_MS === 0 && window.end % FIVE_MINUTES_MS === 0 && window.end > window.start;

export type ReferencePoolOptions = {
  maxDeviation: number;
  minTrades1h: number;
  minUniqueTraders1h: number;
  minVolumeUsd1h: number;
};

export const REFERENCE_POOL_DEFAULTS: ReferencePoolOptions = { maxDeviation: 0.01, minTrades1h: 30, minUniqueTraders1h: 10, minVolumeUsd1h: 10_000 };

export type PoolRejection = 'no_price' | 'price_deviation' | 'few_trades' | 'few_traders' | 'low_volume';

export type ReferencePoolResult =
  | { ok: true; pool: PoolStats; rejected: { address: string; reason: PoolRejection }[] }
  | { ok: false; reason: 'no_reference_pool'; rejected: { address: string; reason: PoolRejection }[] };

function rejection(pool: PoolStats, price: number, options: ReferencePoolOptions): PoolRejection | null {
  if (pool.priceUsd === null || !Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0) return 'no_price';
  if (Math.abs(pool.priceUsd - price) / price > options.maxDeviation) return 'price_deviation';
  const h1 = pool.transactions.h1;
  if (h1.buys + h1.sells < options.minTrades1h) return 'few_trades';
  if (h1.uniqueTraders < options.minUniqueTraders1h) return 'few_traders';
  if (pool.volumeUsd.h1 < options.minVolumeUsd1h) return 'low_volume';
  return null;
}

/**
 * Picks the pool that is allowed to stand in for the asset price. Pools that disagree with CoinGecko
 * by more than 1%, or that barely trade, are dropped. The rest are ranked by unique traders and h1
 * volume (the sum of both ranks, then volume). `reserveInUsd` is never read: fake pools report
 * billions of reserve.
 */
export function pickReferencePool(pools: PoolStats[], coingeckoPrice: number, options: Partial<ReferencePoolOptions> = {}): ReferencePoolResult {
  const rules = { ...REFERENCE_POOL_DEFAULTS, ...options };
  const rejected: { address: string; reason: PoolRejection }[] = [];
  const eligible: PoolStats[] = [];
  const priceIsUsable = Number.isFinite(coingeckoPrice) && coingeckoPrice > 0;
  for (const pool of pools) {
    const reason = priceIsUsable ? rejection(pool, coingeckoPrice, rules) : 'no_price';
    if (reason) rejected.push({ address: pool.address, reason });
    else eligible.push(pool);
  }
  const rank = (value: (pool: PoolStats) => number) => {
    const sorted = [...eligible].sort((a, b) => value(b) - value(a));
    return new Map(sorted.map((pool, index) => [pool.address, index]));
  };
  const byTraders = rank(pool => pool.transactions.h1.uniqueTraders), byVolume = rank(pool => pool.volumeUsd.h1);
  const score = (pool: PoolStats) => byTraders.get(pool.address)! + byVolume.get(pool.address)!;
  const best = [...eligible].sort((a, b) =>
    score(a) - score(b) || b.volumeUsd.h1 - a.volumeUsd.h1 || b.transactions.h1.uniqueTraders - a.transactions.h1.uniqueTraders || a.address.localeCompare(b.address))[0];
  return best ? { ok: true, pool: best, rejected } : { ok: false, reason: 'no_reference_pool', rejected };
}

/** The point at exactly `timestamp` (epoch ms). A neighbouring point is never used instead. */
export function pointAt(series: PricePoint[], timestamp: number): PricePoint | 'missing' {
  return series.find(point => point.at === timestamp) ?? 'missing';
}

export type MoveStats = {
  samples: number;
  medianAbsMovePct: number | null;
  upFrequency: number | null;
  atLeast: { thresholdPct: number; frequency: number | null }[];
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Change in percent between every point and the one exactly `windowMinutes` later. Overlapping
 * windows count, so a 15-minute window over 5-minute points yields one sample per start point.
 * Pairs with a missing end point are skipped.
 */
export function moveStats(series: PricePoint[], windowMinutes: number, thresholdsPct: number[] = []): MoveStats {
  const offset = windowMinutes * 60_000, byTime = new Map(series.map(point => [point.at, point.price]));
  const changes = offset > 0 && Number.isFinite(offset) ? series.flatMap(point => {
    const end = byTime.get(point.at + offset);
    return end === undefined || !(point.price > 0) ? [] : [((end - point.price) / point.price) * 100];
  }) : [];
  const abs = changes.map(Math.abs), share = (count: number) => (changes.length ? count / changes.length : null);
  return {
    samples: changes.length,
    medianAbsMovePct: changes.length ? median(abs) : null,
    upFrequency: share(changes.filter(change => change > 0).length),
    atLeast: thresholdsPct.map(thresholdPct => ({ thresholdPct, frequency: share(abs.filter(change => change >= thresholdPct).length) })),
  };
}
