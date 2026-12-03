ALTER TABLE plot_private.lol_market_creation
  ADD COLUMN twitch_id text,
  ADD COLUMN display_name text;

-- Existing subscriptions may already have a previously authenticated Twitch identity.
UPDATE plot_private.lol_market_creation AS profile
SET twitch_id = linked.subject, display_name = linked.display_name
FROM (
  SELECT namespace, login, min(subject) AS subject, min(display_name) AS display_name
  FROM plot_private.account_identities
  WHERE provider = 'twitch' AND subject ~ '^[0-9]{1,40}$'
  GROUP BY namespace, login
  HAVING count(*) = 1
) AS linked
WHERE profile.namespace = linked.namespace AND profile.channel = linked.login;

ALTER TABLE plot_private.plot_twitch_markets
  ADD COLUMN operator_managed boolean NOT NULL DEFAULT false;
