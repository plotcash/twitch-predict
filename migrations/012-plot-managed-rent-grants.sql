-- Lamports the sponsor sends to a managed (Crossmint) wallet so it can pay a new position's rent.
-- Managed wallets submit their own transaction, so the sponsor cannot be the instruction payer.
CREATE TABLE IF NOT EXISTS plot_managed_rent_grants (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL,
  wallet text NOT NULL,
  lamports bigint NOT NULL CHECK (lamports > 0),
  signature text NOT NULL UNIQUE,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  transaction_bytes text NOT NULL,
  blockhash text NOT NULL,
  last_valid_block_height bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved', 'confirmed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS plot_managed_rent_grants_request ON plot_managed_rent_grants (user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS plot_managed_rent_grants_user ON plot_managed_rent_grants (user_id);
REVOKE ALL ON plot_managed_rent_grants FROM PUBLIC;
