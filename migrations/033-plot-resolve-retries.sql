-- A resolve that cannot be sent backs off and stops after a few tries, so the worker alerts once instead of looping.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_retry_at timestamptz;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS resolve_failed_at timestamptz;
