-- #202: the reference queue. `reference_due_at` is when the start price of that window may be read again: set when
-- the market opens, moved back when the source still had no point (so a stuck window stops holding the queue) and
-- cleared once the reference is stored. Additive: the code before #202 never reads it, and existing rows start due
-- right away so any window still open keeps being read.
ALTER TABLE plot_private.trading_market_resolution ADD COLUMN IF NOT EXISTS reference_due_at timestamptz;
UPDATE plot_private.trading_market_resolution SET reference_due_at=opened_at WHERE reference_due_at IS NULL AND reference IS NULL AND evidence IS NULL;
ALTER TABLE plot_private.trading_market_resolution ALTER COLUMN reference_due_at SET DEFAULT now();
CREATE INDEX IF NOT EXISTS trading_market_resolution_reference_queue ON plot_private.trading_market_resolution(namespace,reference_due_at,broadcaster,prediction) WHERE reference IS NULL AND evidence IS NULL;
