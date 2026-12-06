-- Sessions expire after inactivity and after a maximum lifetime (issue #137).
-- Additive and compatible with the previous code: it inserts (namespace, token_hash, account_id) and the
-- defaults fill both columns. Existing rows get the migration instant, so they start counting at deploy.
ALTER TABLE plot_private.account_sessions
 ADD COLUMN IF NOT EXISTS last_used_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS counted_from timestamptz NOT NULL DEFAULT now();
