-- Byte bounties (#111): their registration with Byte after the transfer is verified on-chain. Lives in the sponsor
-- database next to plot_managed_intents; migrate() also applies it to the app database, where it stays unused.
-- A new table: older code never reads it.
CREATE TABLE IF NOT EXISTS plot_byte_incentives (
  intent_id uuid PRIMARY KEY,               -- plot_managed_intents.id
  broadcaster text NOT NULL, prediction text NOT NULL, pm text NOT NULL,
  option smallint NOT NULL CHECK (option BETWEEN 0 AND 5),
  units bigint NOT NULL CHECK (units > 0), wallet text NOT NULL,
  signature text UNIQUE,
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','pending','registered','rejected')),
  attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- Only Plot's own code (http_4xx, http_5xx, timeout, attempts_exhausted), never Byte's text.
  last_error text, created_at timestamptz NOT NULL DEFAULT now(), registered_at timestamptz
);
CREATE INDEX IF NOT EXISTS plot_byte_incentives_due ON plot_byte_incentives (next_attempt_at) WHERE status IN ('prepared','pending');
REVOKE ALL ON plot_byte_incentives FROM PUBLIC;
