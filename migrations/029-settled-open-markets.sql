-- #165: markets the release before #136 settled as never created (chain_settled_at set) but left open. No chain view ever existed for them.
-- Idempotent data fix: only phase changes, so the previous release keeps reading them as before (it never lists a canceled market).
UPDATE plot_private.plot_twitch_markets m SET phase='canceled'
WHERE m.phase IN ('open','locked') AND m.chain_settled_at IS NOT NULL AND m.provider_market_id IS NULL
  AND EXISTS (SELECT 1 FROM plot_private.plot_market_views v
    WHERE v.namespace=m.namespace AND v.broadcaster=m.broadcaster AND v.prediction=m.prediction AND v.final AND v.view IS NULL);
-- The sweep looks for settled markets that are still open.
CREATE INDEX IF NOT EXISTS plot_twitch_markets_settled_open ON plot_private.plot_twitch_markets(namespace) WHERE chain_settled_at IS NOT NULL AND phase IN ('open','locked');
