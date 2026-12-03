-- A market whose chain state is resolved or canceled has no further chain operation, so reconciliation skips it.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS chain_settled_at timestamptz;
CREATE INDEX IF NOT EXISTS plot_twitch_markets_unsettled ON plot_private.plot_twitch_markets(namespace) WHERE chain_settled_at IS NULL;
-- When the send call returned or failed. Its blockhash was fetched before this moment, so it bounds the expiry.
ALTER TABLE plot_private.plot_chain_commands ADD COLUMN IF NOT EXISTS sent_at timestamptz;
