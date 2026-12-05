-- The option viewers can back with a bounty (#111). NULL: none, so no Add. Older code never names it and writes NULL.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS backed_outcome text;
ALTER TABLE plot_private.plot_twitch_markets DROP CONSTRAINT IF EXISTS plot_twitch_markets_backed_outcome;
ALTER TABLE plot_private.plot_twitch_markets ADD CONSTRAINT plot_twitch_markets_backed_outcome
  CHECK (backed_outcome IS NULL OR outcomes ? backed_outcome);
-- Open LoL markets: the streamer's positive achievement (fewer deaths is the second option).
UPDATE plot_private.plot_twitch_markets m
SET backed_outcome = CASE l.metric WHEN 'deaths' THEN '1' ELSE '0' END
FROM plot_private.lol_market_resolution l
WHERE l.namespace=m.namespace AND l.broadcaster=m.broadcaster AND l.prediction=m.prediction
  AND m.backed_outcome IS NULL AND m.chain_settled_at IS NULL
  AND m.outcomes ? (CASE l.metric WHEN 'deaths' THEN '1' ELSE '0' END);
