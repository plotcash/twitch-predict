CREATE TABLE IF NOT EXISTS plot_managed_intents (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  wallet text NOT NULL,
  operation text NOT NULL,
  program_id text NOT NULL,
  instruction text NOT NULL,
  accounts jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'prepared',
  signature text,
  CONSTRAINT plot_managed_intents_idempotency UNIQUE (user_id, idempotency_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS plot_managed_intents_signature
  ON plot_managed_intents (signature)
  WHERE signature IS NOT NULL;
REVOKE ALL ON plot_managed_intents FROM PUBLIC;
