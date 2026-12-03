CREATE TABLE IF NOT EXISTS plot_private.lol_market_creation (
 namespace text NOT NULL,
 account_id text NOT NULL,
 broadcaster text NOT NULL,
 settings jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 1,
 last_opened_at timestamptz,
 last_closes_at timestamptz,
 market_ids jsonb NOT NULL DEFAULT '[]',
 PRIMARY KEY (namespace, account_id),
 UNIQUE (namespace, broadcaster),
 FOREIGN KEY (namespace, account_id) REFERENCES plot_private.accounts(namespace, id) ON DELETE CASCADE
);
REVOKE ALL ON plot_private.lol_market_creation FROM PUBLIC;
