-- Lamports the sponsor sends to a managed (Crossmint) wallet so it can pay a new position's rent.
-- Managed wallets submit their own transaction, so the sponsor cannot be the instruction payer.
CREATE TABLE IF NOT EXISTS plot_managed_rent_grants (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL,
  wallet text NOT NULL,
  lamports bigint NOT NULL CHECK (lamports > 0),
  signature text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plot_managed_rent_grants_user ON plot_managed_rent_grants (user_id);
REVOKE ALL ON plot_managed_rent_grants FROM PUBLIC;
