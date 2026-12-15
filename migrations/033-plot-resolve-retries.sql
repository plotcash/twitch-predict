-- A failed resolve backs off and retries until timeout, alerting once on the first failure.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_retry_at timestamptz;
-- Kept nullable for compatibility with existing readers; a failed resolve is never stopped any more.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_failed_at timestamptz;
