-- Byte bounties (#111): a signature the wallet produced that Plot could not verify yet (the server broadcast it, or the
-- client submitted it before it confirmed). The worker verifies it on-chain against the intent, then registers the bounty,
-- fails it, or drops a signature that proves to be another transfer. Sponsor database; migrate() also applies it to the
-- app database, where it stays unused. Additive and nullable: older code never names it.
ALTER TABLE plot_byte_incentives ADD COLUMN IF NOT EXISTS candidate_signature text;
