-- #182: what an automatic trading market asks and how it was decided, one row per market.
-- Additive only: a new table that the code before #182 never reads.
CREATE TABLE IF NOT EXISTS plot_private.trading_market_resolution (
 namespace text NOT NULL,
 broadcaster text NOT NULL,
 prediction text NOT NULL,
 login text NOT NULL CHECK (login ~ '^[a-z0-9_]{1,40}$'),
 -- The TradingAsset the channel watched when the market opened (src/trading/types.ts).
 asset jsonb NOT NULL CHECK (jsonb_typeof(asset)='object'),
 template text NOT NULL CHECK (template IN ('direction','move','momentum')),
 -- Outcome '0' (yes) wins when the rule holds: close_above_open, close_below_open or abs_change_at_least_threshold.
 rule text NOT NULL CHECK (rule IN ('close_above_open','close_below_open','abs_change_at_least_threshold')),
 -- Both on multiples of 5 minutes UTC; window_start is after the market's closes_at.
 window_start timestamptz NOT NULL,
 window_end timestamptz NOT NULL,
 -- Percent, only for 'move'.
 threshold numeric,
 -- Where the start and end prices are read: CoinGecko's aggregated series or the reference pool's 1-minute candles.
 data_source text NOT NULL CHECK (data_source IN ('coingecko_market_chart','onchain_pool_ohlcv')),
 -- What the worker saw when it opened the market (the 24 h move statistics or the momentum trigger).
 context jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(context)='object'),
 opened_at timestamptz NOT NULL,
 -- Failures of the price source while resolving (rate limits excluded) and when the first one happened; reset when it answers.
 source_failures integer NOT NULL DEFAULT 0 CHECK (source_failures >= 0),
 first_source_failure_at timestamptz,
 -- Set together with the market's phase: the request, the two points with their timestamps, fetchedAt and the rule.
 evidence jsonb,
 decided_at timestamptz,
 CHECK (window_end > window_start),
 CHECK ((rule='abs_change_at_least_threshold') = (threshold IS NOT NULL)),
 CHECK ((evidence IS NULL) = (decided_at IS NULL)),
 CHECK ((source_failures = 0) = (first_source_failure_at IS NULL)),
 PRIMARY KEY (namespace,broadcaster,prediction),
 FOREIGN KEY (namespace,broadcaster,prediction) REFERENCES plot_private.plot_twitch_markets(namespace,broadcaster,prediction) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS trading_market_resolution_pending ON plot_private.trading_market_resolution(namespace,window_end) WHERE evidence IS NULL;
CREATE INDEX IF NOT EXISTS trading_market_resolution_login ON plot_private.trading_market_resolution(namespace,login,opened_at DESC);
ALTER TABLE plot_private.trading_market_resolution ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plot_private.trading_market_resolution FROM PUBLIC;
