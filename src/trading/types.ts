export type TradingAsset =
  | { kind: 'coin'; coingeckoId: string; symbol: string; name: string }
  | { kind: 'solana_token'; mint: string; pool: string; symbol: string; name: string };

export type TradingTemplate = 'direction' | 'move' | 'momentum';

/** Both bounds are epoch milliseconds, UTC, aligned to multiples of 5 minutes. */
export type TradingWindow = { start: number; end: number };

export type PriceSource = 'coingecko_simple_price' | 'coingecko_market_chart' | 'onchain_pool_ohlcv';

/** `at` is epoch milliseconds. */
export type PricePoint = { at: number; price: number; source: PriceSource };

/** Every template is binary: `yes` is "up" (direction), "moves at least the threshold" (move) or "beats the usual move" (momentum). */
export type TradingSide = 'yes' | 'no';

export type TradingRule = 'close_above_open' | 'abs_change_at_least_threshold' | 'abs_change_above_median';

export type TradingCancelReason = 'missing_point' | 'flat_price' | 'unsafe_reference_pool' | 'data_unavailable';

export type TradingPendingReason = 'window_open' | 'data_delayed';

export type TradingEvidence = {
  template: TradingTemplate;
  rule: TradingRule;
  window: TradingWindow;
  /** Endpoint path and query parameters of the request, never the key. */
  request: { endpoint: string; params: Record<string, string> };
  points: PricePoint[];
  /** ISO-8601 time of the response the points came from. */
  fetchedAt: string;
  thresholdPct?: number;
  changePct?: number;
};

export type TradingDecision =
  | { phase: 'resolved'; winner: TradingSide; evidence: TradingEvidence }
  | { phase: 'canceled'; reason: TradingCancelReason; evidence: TradingEvidence }
  | { phase: 'pending'; reason: TradingPendingReason };

export type PoolTransactions = { buys: number; sells: number; buyers: number; sellers: number; uniqueTraders: number };

/**
 * A DEX pool as GeckoTerminal reports it. `priceUsd` is the USD price of the base token, except for pools
 * returned by `tokenPools(mint)`, where it is the price of that `mint` whichever side of the pair it is on.
 */
export type PoolStats = {
  address: string;
  name: string;
  dex: string | null;
  baseToken: string;
  quoteToken: string;
  priceUsd: number | null;
  createdAt: string | null;
  reserveInUsd: number;
  volumeUsd: { m5: number; h1: number; h24: number };
  transactions: { m5: PoolTransactions; h1: PoolTransactions; h24: PoolTransactions };
};
