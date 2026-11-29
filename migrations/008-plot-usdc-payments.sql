CREATE TABLE IF NOT EXISTS plot_private.plot_usdc_payments (
  namespace text NOT NULL,
  id text NOT NULL,
  wallet text NOT NULL,
  amount text NOT NULL,
  recipient text NOT NULL,
  mint text NOT NULL,
  units text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  payment_signature text,
  PRIMARY KEY (namespace, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS plot_usdc_payments_signature
  ON plot_private.plot_usdc_payments (namespace, payment_signature)
  WHERE payment_signature IS NOT NULL;
