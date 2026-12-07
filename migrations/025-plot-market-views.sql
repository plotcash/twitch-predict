-- #129: last chain view of each market, written only by the market-view worker.
-- A new table: older code never reads it, so a rollback leaves it inert.
CREATE TABLE IF NOT EXISTS plot_private.plot_market_views (
  namespace text NOT NULL,
  broadcaster text NOT NULL,
  prediction text NOT NULL,
  view jsonb,                            -- MarketView; NULL = the chain answered without a valid view (absent/invalid)
  final boolean NOT NULL DEFAULT false,  -- resolved/canceled on chain, or absent and settled: never read again
  observed_at timestamptz NOT NULL DEFAULT now(), -- last write; schedules re-reads, never read by the feed (Q2)
  PRIMARY KEY (namespace, broadcaster, prediction)
);
REVOKE ALL ON plot_private.plot_market_views FROM PUBLIC;
