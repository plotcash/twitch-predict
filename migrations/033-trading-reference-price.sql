-- #202: the start price of a trading window, read as soon as the source publishes it, so the market API shows it
-- while the window runs. Additive only: a nullable column the code before #202 never reads.
ALTER TABLE plot_private.trading_market_resolution ADD COLUMN IF NOT EXISTS reference jsonb CHECK (reference IS NULL OR jsonb_typeof(reference)='object');
