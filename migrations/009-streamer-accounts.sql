CREATE TABLE IF NOT EXISTS plot_private.account_roles (
 namespace text NOT NULL,
 account_id text NOT NULL,
 is_streamer boolean NOT NULL DEFAULT false,
 PRIMARY KEY(namespace, account_id)
);
REVOKE ALL ON plot_private.account_roles FROM PUBLIC;
ALTER TABLE plot_private.account_roles ENABLE ROW LEVEL SECURITY;
