ALTER TABLE plot_private.plot_twitch_markets
  ADD COLUMN provider_id text NOT NULL DEFAULT 'solana-devnet',
  ADD COLUMN provider_market_id text;

CREATE UNIQUE INDEX plot_twitch_markets_provider_market_id_unique
  ON plot_private.plot_twitch_markets (namespace, provider_id, provider_market_id)
  WHERE provider_market_id IS NOT NULL;

CREATE TABLE plot_private.market_funding_orders (
  namespace text NOT NULL,
  provider_id text NOT NULL,
  broadcaster text NOT NULL,
  prediction text NOT NULL,
  wallet text NOT NULL,
  intent_id text NOT NULL,
  checkout jsonb,
  PRIMARY KEY (namespace, provider_id, broadcaster, prediction, wallet, intent_id)
);

ALTER TABLE plot_private.market_funding_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plot_private.market_funding_orders FROM PUBLIC;
