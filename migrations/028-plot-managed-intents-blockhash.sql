-- Blockhash of the verified transaction, so reconcile can tell when a confirmed one can no longer land (#135).
-- Additive and nullable: the previous code neither reads nor writes it. Also applied to the sponsor database by initializeManagedIntents.
ALTER TABLE plot_managed_intents ADD COLUMN IF NOT EXISTS recent_blockhash text;
