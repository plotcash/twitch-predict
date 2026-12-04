CREATE TABLE IF NOT EXISTS plot_private.lol_market_resolution (
 namespace text NOT NULL,
 broadcaster text NOT NULL,
 prediction text NOT NULL,
 accounts jsonb NOT NULL,
 opened_at timestamptz NOT NULL,
 metric text NOT NULL CHECK (metric IN ('win','kills','deaths','assists')),
 threshold numeric,
 -- OP.GG ids already in the history when the market opened: none of them can be the next game.
 known_games jsonb NOT NULL DEFAULT '[]',
 -- The first ranked game seen live after opening: {id, riotId, startedAt}. Its result must be indexed before resolving.
 live_game jsonb,
 evidence jsonb,
 CHECK ((metric='win') = (threshold IS NULL)),
 PRIMARY KEY(namespace,broadcaster,prediction),
 FOREIGN KEY(namespace,broadcaster,prediction) REFERENCES plot_private.plot_twitch_markets(namespace,broadcaster,prediction) ON DELETE CASCADE
);
ALTER TABLE plot_private.lol_market_resolution ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plot_private.lol_market_resolution FROM PUBLIC;

-- Markets opened before this table existed: recover the rule from the exact title and labels the LoL worker writes.
INSERT INTO plot_private.lol_market_resolution(namespace,broadcaster,prediction,accounts,opened_at,metric,threshold)
SELECT m.namespace,m.broadcaster,m.prediction,c.settings->'accounts',m.created_at,COALESCE(stat.parts[2],'win'),stat.parts[1]::numeric
FROM plot_private.plot_twitch_markets m
JOIN plot_private.lol_market_creation c ON c.namespace=m.namespace AND c.twitch_id=m.broadcaster
LEFT JOIN LATERAL (
 SELECT regexp_match(m.title,'^Will .+ record over ([0-9]+\.5) (kills|deaths|assists) in their next ranked game after close\?$') AS parts
) stat ON true
WHERE m.chain_settled_at IS NULL AND m.phase IN ('open','locked') AND m.created_at<m.closes_at
 AND ((m.title ~ '^Will .+ win their next LoL ranked game after close\?$' AND m.outcome_labels='{"0":"Win","1":"Lose"}'::jsonb)
  OR (stat.parts IS NOT NULL AND m.outcome_labels=jsonb_build_object('0','Over '||stat.parts[1],'1','Under '||stat.parts[1])))
ON CONFLICT DO NOTHING;
