CREATE TABLE IF NOT EXISTS plot_private.schema_migrations (
 name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS plot_private.accounts (
 namespace text NOT NULL, id text NOT NULL, name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), bot_enabled boolean NOT NULL DEFAULT false,
 bot_epoch text, PRIMARY KEY(namespace,id)
);
CREATE TABLE IF NOT EXISTS plot_private.account_identities (
 namespace text NOT NULL, account_id text NOT NULL, provider text NOT NULL,
 subject text NOT NULL, login text, display_name text, email text, linked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(namespace,provider,subject), UNIQUE(namespace,account_id,provider),
 FOREIGN KEY(namespace,account_id) REFERENCES plot_private.accounts(namespace,id) ON DELETE CASCADE,
 CHECK(provider IN ('wallet','twitch','google'))
);
CREATE TABLE IF NOT EXISTS plot_private.account_sessions (
 namespace text NOT NULL, token_hash text NOT NULL, account_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(namespace,token_hash),
 FOREIGN KEY(namespace,account_id) REFERENCES plot_private.accounts(namespace,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS account_sessions_account ON plot_private.account_sessions(namespace,account_id);
CREATE TABLE IF NOT EXISTS plot_private.identity_roles (
 namespace text NOT NULL, account_id text NOT NULL, is_streamer boolean NOT NULL DEFAULT false,
 PRIMARY KEY(namespace,account_id),
 FOREIGN KEY(namespace,account_id) REFERENCES plot_private.accounts(namespace,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS plot_private.followed_channels (
 namespace text NOT NULL, login text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(namespace,login), CHECK(login ~ '^[a-z0-9_]{1,40}$')
);
CREATE TABLE IF NOT EXISTS plot_private.auth_challenges (
 namespace text NOT NULL, id text NOT NULL, wallet text NOT NULL, origin text NOT NULL,
 message text NOT NULL, expires_at timestamptz NOT NULL, account_id text,
 PRIMARY KEY(namespace,id)
);
CREATE TABLE IF NOT EXISTS plot_private.oauth_flows (
 namespace text NOT NULL, provider text NOT NULL, id text NOT NULL, stage text NOT NULL,
 cookie_hash text NOT NULL, expires_at timestamptz NOT NULL, account_id text, wallet text,
 nonce_hash text, kind text, twitch_id text, subject text, login text, display_name text,
 email text, linked_at timestamptz, PRIMARY KEY(namespace,provider,id),
 CHECK(stage IN ('flow','ticket'))
);
CREATE INDEX IF NOT EXISTS oauth_expiration ON plot_private.oauth_flows(expires_at);
CREATE TABLE IF NOT EXISTS plot_private.bot_authorizations (
 namespace text PRIMARY KEY, bot_id text NOT NULL, login text NOT NULL,
 client_id text NOT NULL, authorized_at timestamptz NOT NULL DEFAULT now(), next_send_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS plot_private.bot_channels (
 namespace text NOT NULL, channel_id text NOT NULL, phase text NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now(), error text, PRIMARY KEY(namespace,channel_id)
);
CREATE TABLE IF NOT EXISTS plot_private.bot_deliveries (
 namespace text NOT NULL, id text NOT NULL, channel_id text NOT NULL, epoch text NOT NULL,
 message text NOT NULL, status text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now(),
 error text, PRIMARY KEY(namespace,id), CHECK(status IN ('pending','sending','sent','failed'))
);
CREATE INDEX IF NOT EXISTS bot_pending ON plot_private.bot_deliveries(namespace,created_at) WHERE status='pending';
CREATE TABLE IF NOT EXISTS plot_private.worker_status (
 namespace text NOT NULL, worker text NOT NULL, checked_at timestamptz NOT NULL DEFAULT now(),
 source_error text, PRIMARY KEY(namespace,worker)
);
CREATE TABLE IF NOT EXISTS plot_private.waitlist (
 namespace text NOT NULL, email text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(namespace,email)
);
INSERT INTO plot_private.waitlist(namespace,email,created_at)
 SELECT namespace,entry->>'email',(entry->>'createdAt')::timestamptz
 FROM plot_private.documents CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN name='waitlist' AND jsonb_typeof(data)='array' THEN data ELSE '[]'::jsonb END) entry
 WHERE name='waitlist' ON CONFLICT DO NOTHING;
DO $$
DECLARE table_name text; role_name text;
BEGIN
 FOREACH table_name IN ARRAY ARRAY['schema_migrations','accounts','account_identities','account_sessions','identity_roles','followed_channels','auth_challenges','oauth_flows','bot_authorizations','bot_channels','bot_deliveries','worker_status','waitlist'] LOOP
  EXECUTE format('ALTER TABLE plot_private.%I ENABLE ROW LEVEL SECURITY',table_name);
  EXECUTE format('REVOKE ALL ON plot_private.%I FROM PUBLIC',table_name);
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
    EXECUTE format('REVOKE ALL ON plot_private.%I FROM %I',table_name,role_name);
   END IF;
  END LOOP;
 END LOOP;
END $$;
