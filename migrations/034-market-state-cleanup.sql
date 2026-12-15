-- #172: legacy rows whose projection fell out of step with the chain, cleaned idempotently for the previous release too.
-- A command reserved by a process that died before stamping sent_at blocked its operation forever (e.g. a stuck cancel).
DELETE FROM plot_private.plot_chain_commands
WHERE operation IN ('lock','resolve','cancel')
  AND sent_at IS NULL AND submitted_at < now() - interval '120 seconds';

-- Markets settled on chain with a final stored view keep a phase that contradicted it (open/canceled or resolved/canceled).
UPDATE plot_private.plot_twitch_markets m
SET phase=CASE WHEN v.view->>'chainStatus'='canceled' THEN 'canceled' ELSE 'resolved' END,
    winner=CASE WHEN v.view->>'chainStatus'='canceled' THEN NULL ELSE m.winner END,
    source='chain'
FROM plot_private.plot_market_views v
WHERE v.namespace=m.namespace AND v.broadcaster=m.broadcaster AND v.prediction=m.prediction
  AND v.final AND v.view IS NOT NULL
  AND v.view->>'chainStatus' IN ('resolved','canceled')
  AND m.phase<>CASE WHEN v.view->>'chainStatus'='canceled' THEN 'canceled' ELSE 'resolved' END
  AND ((v.view->>'chainStatus'='canceled' AND m.phase IN ('open','locked','resolved'))
    OR (v.view->>'chainStatus'='resolved' AND m.phase IN ('open','locked','canceled')));

-- A Byte row whose provider_market_id is not a pm_ id never existed on Byte: it ends canceled and paid, with no stale view.
WITH bad AS (
  SELECT namespace,broadcaster,prediction
  FROM plot_private.plot_twitch_markets
  WHERE provider_id='byte-usdc-devnet' AND chain_settled_at IS NOT NULL
    AND provider_market_id IS NOT NULL AND provider_market_id !~ '^pm_'
)
UPDATE plot_private.plot_market_views v
SET view=NULL, final=true, observed_at=now()
FROM bad
WHERE v.namespace=bad.namespace AND v.broadcaster=bad.broadcaster AND v.prediction=bad.prediction;

UPDATE plot_private.plot_twitch_markets
SET phase=CASE WHEN phase IN ('open','locked') THEN 'canceled' ELSE phase END,
    winner=CASE WHEN phase IN ('open','locked') THEN NULL ELSE winner END,
    source=CASE WHEN phase IN ('open','locked') THEN 'chain' ELSE source END,
    provider_market_id=NULL,
    payouts_settled_at=COALESCE(payouts_settled_at,now())
WHERE provider_id='byte-usdc-devnet' AND chain_settled_at IS NOT NULL
  AND provider_market_id IS NOT NULL AND provider_market_id !~ '^pm_';

-- Byte markets past their close with no link and no settled-at are never created: the same terminal state the sweep writes.
UPDATE plot_private.plot_twitch_markets
SET phase=CASE WHEN phase IN ('open','locked') THEN 'canceled' ELSE phase END,
    winner=CASE WHEN phase IN ('open','locked') THEN NULL ELSE winner END,
    source=CASE WHEN phase IN ('open','locked') THEN 'chain' ELSE source END,
    chain_settled_at=COALESCE(chain_settled_at,now()),
    payouts_settled_at=COALESCE(payouts_settled_at,now())
WHERE provider_id='byte-usdc-devnet'
  AND (provider_market_id IS NULL OR provider_market_id !~ '^pm_')
  AND closes_at <= now() - interval '60 seconds'
  AND (chain_settled_at IS NULL OR phase IN ('open','locked'));

-- Let the payout worker re-evaluate rows that were waiting on a long backoff after earlier failures.
UPDATE plot_private.plot_twitch_markets
SET payouts_retry_at=NULL
WHERE chain_settled_at IS NOT NULL AND payouts_settled_at IS NULL AND payouts_retry_at IS NOT NULL;
