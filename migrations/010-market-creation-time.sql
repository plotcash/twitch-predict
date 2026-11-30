ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE plot_private.plot_twitch_markets ALTER COLUMN created_at SET DEFAULT now();
