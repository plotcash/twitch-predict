ALTER TABLE plot_private.lol_market_creation ADD COLUMN channel text;

UPDATE plot_private.lol_market_creation AS settings
SET channel = twitch.login
FROM plot_private.account_identities AS twitch
WHERE twitch.namespace = settings.namespace
  AND twitch.account_id = settings.account_id
  AND twitch.provider = 'twitch'
  AND twitch.subject = settings.broadcaster;

-- Keep prior settings for disconnected accounts without giving them an active channel.
UPDATE plot_private.lol_market_creation SET channel = 'disconnected:' || broadcaster WHERE channel IS NULL;

ALTER TABLE plot_private.lol_market_creation
  DROP CONSTRAINT lol_market_creation_pkey,
  DROP CONSTRAINT lol_market_creation_namespace_broadcaster_key,
  DROP COLUMN account_id,
  DROP COLUMN broadcaster,
  ALTER COLUMN channel SET NOT NULL,
  ADD PRIMARY KEY (namespace, channel);
