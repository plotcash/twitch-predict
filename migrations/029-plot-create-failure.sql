-- The last failed create attempt ({reason, status}) of a market, shown to the operator until a retry links it (#164).
-- Additive and nullable: the previous code neither reads nor writes it.
ALTER TABLE plot_private.plot_chain_commands ADD COLUMN IF NOT EXISTS failure jsonb;
