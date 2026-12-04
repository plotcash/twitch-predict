-- The worker pays winners and refunds after a market is final. Markets finished before this change are paid too.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS payouts_settled_at timestamptz;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS payouts_retry_at timestamptz;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS payouts_attempts integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS plot_twitch_markets_unpaid ON plot_private.plot_twitch_markets(namespace) WHERE chain_settled_at IS NOT NULL AND payouts_settled_at IS NULL;
