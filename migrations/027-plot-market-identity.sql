-- The on-chain identity of each market (twitchMarketHash in src/cloud/plot/identity.ts), stored so account reads and bet
-- preparation find a market by index instead of hashing the whole table (#132).
-- Compatible with the previous code: a generated column is filled on INSERT/UPDATE without being named, and the previous
-- code never selects it. A rollback leaves it, the functions and the index unused.
-- convert_to is STABLE; with a fixed UTF8 target it is immutable, so it is wrapped in IMMUTABLE SQL functions.
CREATE OR REPLACE FUNCTION plot_private.plot_identity_part(value text) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT set_byte(set_byte(set_byte(set_byte('\x00000000'::bytea,0,octet_length(convert_to(value,'UTF8'))&255),1,(octet_length(convert_to(value,'UTF8'))>>8)&255),2,(octet_length(convert_to(value,'UTF8'))>>16)&255),3,(octet_length(convert_to(value,'UTF8'))>>24)&255)||convert_to(value,'UTF8')
$$;
CREATE OR REPLACE FUNCTION plot_private.twitch_market_hash(broadcaster text, prediction text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT encode(sha256(convert_to('plot:market:v1','UTF8')||plot_private.plot_identity_part('twitch')||plot_private.plot_identity_part(broadcaster)||plot_private.plot_identity_part(prediction)),'hex')
$$;
REVOKE ALL ON FUNCTION plot_private.plot_identity_part(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION plot_private.twitch_market_hash(text,text) FROM PUBLIC;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS market_identity text
  GENERATED ALWAYS AS (plot_private.twitch_market_hash(broadcaster, prediction)) STORED;
CREATE INDEX IF NOT EXISTS plot_twitch_markets_identity ON plot_private.plot_twitch_markets (namespace, market_identity);
