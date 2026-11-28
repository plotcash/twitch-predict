CREATE TABLE IF NOT EXISTS plot_private.plot_sol_payments (
 namespace text NOT NULL, id text NOT NULL, wallet text NOT NULL, amount numeric(20,0) NOT NULL,
 recipient text NOT NULL, lamports bigint NOT NULL CHECK (lamports > 0 AND lamports <= 9007199254740991),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 payment_signature text, PRIMARY KEY(namespace,id), CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS plot_sol_payment_signature_unique ON plot_private.plot_sol_payments(payment_signature) WHERE payment_signature IS NOT NULL;
REVOKE ALL ON plot_private.plot_sol_payments FROM PUBLIC;
