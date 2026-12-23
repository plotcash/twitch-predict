export type TradingAsset =
  | { kind: 'coin'; coingeckoId: string; symbol: string; name: string }
  | { kind: 'solana_token'; mint: string; pool: string; symbol: string; name: string };

export type TradingTemplate = 'direction' | 'move' | 'momentum';

/** Both bounds are epoch milliseconds, UTC, aligned to multiples of 5 minutes. */
export type TradingWindow = { start: number; end: number };

export type PriceSource = 'coingecko_simple_price' | 'coingecko_market_chart' | 'onchain_pool_ohlcv';

/** `at` is epoch milliseconds. */
export type PricePoint = { at: number; price: number; source: PriceSource };

/**
 * Every template is binary: `yes` (outcome '0') wins when the rule holds. Direction is "ends above the start
 * price", move is "moves at least the threshold either way" and momentum is "keeps going the way it just moved".
 */
export type TradingSide = 'yes' | 'no';

export type TradingRule = 'close_above_open' | 'close_below_open' | 'abs_change_at_least_threshold';

/** Where the start and end prices of a market are read. */
export type TradingDataSource = Extract<PriceSource, 'coingecko_market_chart' | 'onchain_pool_ohlcv'>;

export type TradingCancelReason = 'missing_point' | 'data_unavailable' | 'invalid_window';

export type TradingPendingReason = 'window_open' | 'data_delayed';

export type TradingEvidence = {
  template: TradingTemplate;
  rule: TradingRule;
  window: TradingWindow;
  source: TradingDataSource;
  asset: TradingAsset;
  /**
   * Endpoint path and query parameters of the request, never the key, plus the URL it actually went to and the
   * CoinGecko plan (on the keyless public plan, on-chain data comes from api.geckoterminal.com).
   */
  request: { endpoint: string; params: Record<string, string>; url?: string; plan?: string };
  /** The start and end points found, each at its exact timestamp; a missing one is left out. */
  points: PricePoint[];
  /** ISO-8601 time of the response the points came from (absent when the source never answered). */
  fetchedAt?: string;
  decidedAt: string;
  thresholdPct?: number;
  /** (end - start) / start in percent, rounded to 6 decimals for reading; the rule is applied to the exact value. */
  changePct?: number;
  side?: TradingSide;
  cancelReason?: TradingCancelReason;
  /** Why the source did not answer, for 'data_unavailable'. */
  sourceError?: string;
  /** For 'data_unavailable': how many source failures were counted and since when (ISO-8601). */
  sourceFailures?: { count: number; since: string };
};

/**
 * The start price of a window, shown while the window runs: the point at exactly `window_start` from the same
 * source and request the resolution uses (never the key), and the ISO-8601 time of the response it came from.
 */
export type TradingReference = PricePoint & { request: TradingEvidence['request']; fetchedAt: string };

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
