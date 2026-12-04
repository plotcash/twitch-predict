-- Games are Twitch categories: the id is Twitch's, so the catalog is shared by every namespace.
CREATE TABLE plot_private.games (
  id text PRIMARY KEY CHECK (id ~ '^[0-9]{1,40}$'),
  name text NOT NULL CHECK (btrim(name) <> '')
);
ALTER TABLE plot_private.games ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plot_private.games FROM PUBLIC;

INSERT INTO plot_private.games(id, name) VALUES ('21779', 'League of Legends');

-- Category of the channel when the market was created; NULL when it was unknown.
ALTER TABLE plot_private.plot_twitch_markets
  ADD COLUMN game_id text REFERENCES plot_private.games(id);
CREATE INDEX plot_twitch_markets_game_id ON plot_private.plot_twitch_markets(game_id);

-- Only the LoL worker writes these markets, so their game is known.
UPDATE plot_private.plot_twitch_markets AS market
SET game_id = '21779'
WHERE EXISTS (
  SELECT 1 FROM plot_private.lol_market_resolution AS lol
  WHERE lol.namespace = market.namespace AND lol.broadcaster = market.broadcaster AND lol.prediction = market.prediction
)
OR market.title ~ '^Will .+ win their next LoL ranked game after close\?$'
OR market.title ~ '^Will .+ record over [0-9]+\.5 (kills|deaths|assists) in their next ranked game after close\?$';
