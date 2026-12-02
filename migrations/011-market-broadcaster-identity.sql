ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS broadcaster_login text;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS broadcaster_name text;
