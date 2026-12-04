-- Twitch category of the channel when the market was created; NULL when it was unknown.
ALTER TABLE plot_private.plot_twitch_markets
  ADD COLUMN game_id text,
  ADD COLUMN game_name text,
  ADD CONSTRAINT plot_twitch_markets_game_pair CHECK ((game_id IS NULL) = (game_name IS NULL));

-- Only the LoL worker writes these markets, so their game is known.
UPDATE plot_private.plot_twitch_markets AS market
SET game_id = '21779', game_name = 'League of Legends'
WHERE EXISTS (
  SELECT 1 FROM plot_private.lol_market_resolution AS lol
  WHERE lol.namespace = market.namespace AND lol.broadcaster = market.broadcaster AND lol.prediction = market.prediction
)
OR market.title ~ '^Will .+ win their next LoL ranked game after close\?$'
OR market.title ~ '^Will .+ record over [0-9]+\.5 (kills|deaths|assists) in their next ranked game after close\?$';
