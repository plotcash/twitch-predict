-- Wallet lookups of managed intents (account reads, recovery, bet building) and the worker's pending scan use an index (#132).
-- Additive: the previous code neither reads nor writes anything new. Also applied to the sponsor database by initializeManagedIntents.
CREATE INDEX IF NOT EXISTS plot_managed_intents_wallet ON plot_managed_intents (wallet);
CREATE INDEX IF NOT EXISTS plot_managed_intents_submitted ON plot_managed_intents (created_at) WHERE status = 'submitted';
