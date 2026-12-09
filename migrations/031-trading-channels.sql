-- #181: a Twitch channel's trading setup, the asset the streamer is watching and the rules for automatic markets.
-- Additive only: a new table that the code before #181 never reads.
CREATE TABLE IF NOT EXISTS plot_private.trading_channels (
 namespace text NOT NULL,
 login text NOT NULL CHECK (login ~ '^[a-z0-9_]{1,40}$'),
 twitch_id text CHECK (twitch_id ~ '^[0-9]{1,40}$'),
 display_name text,
 -- A TradingAsset from src/trading/types.ts: {kind:'coin',coingeckoId,symbol,name} or {kind:'solana_token',mint,pool,symbol,name}.
 asset jsonb CHECK (asset IS NULL OR jsonb_typeof(asset)='object'),
 settings jsonb NOT NULL CHECK (jsonb_typeof(settings)='object'),
 revision integer NOT NULL DEFAULT 1,
 asset_source text CHECK (asset_source IN ('operator','streamer','chat')),
 asset_updated_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((asset IS NULL) = (asset_source IS NULL) AND (asset IS NULL) = (asset_updated_at IS NULL)),
 PRIMARY KEY (namespace, login)
);
CREATE INDEX IF NOT EXISTS trading_channels_twitch_id ON plot_private.trading_channels(namespace, twitch_id) WHERE twitch_id IS NOT NULL;
ALTER TABLE plot_private.trading_channels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plot_private.trading_channels FROM PUBLIC;
