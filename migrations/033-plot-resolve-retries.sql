-- A resolve that fails transiently backs off and retries until timeout; a deterministic program rejection stops retrying.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_retry_at timestamptz;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_failed_at timestamptz;
