-- Low devnet SOL balance readings for the PLOT resolver, payment and sponsor wallets (#220).
-- Additive only: a new table that the code before #220 never reads or writes.
CREATE TABLE IF NOT EXISTS plot_private.plot_sol_balance_samples (
 namespace text NOT NULL,
 wallet text NOT NULL CHECK (wallet IN ('resolver','payment','sponsor')),
 lamports bigint NOT NULL CHECK (lamports >= 0),
 threshold_lamports bigint NOT NULL CHECK (threshold_lamports >= 0),
 burn_lamports_per_day bigint CHECK (burn_lamports_per_day IS NULL OR burn_lamports_per_day >= 0),
 low boolean NOT NULL,
 observed_at timestamptz NOT NULL,
 PRIMARY KEY (namespace, wallet, observed_at)
);
CREATE INDEX IF NOT EXISTS plot_sol_balance_samples_recent ON plot_private.plot_sol_balance_samples(namespace, wallet, observed_at DESC);
ALTER TABLE plot_private.plot_sol_balance_samples ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plot_private.plot_sol_balance_samples FROM PUBLIC;
