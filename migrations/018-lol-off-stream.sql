-- First moment the worker saw the channel offline or in another category after the market opened; cleared when it returns.
ALTER TABLE plot_private.lol_market_resolution ADD COLUMN off_stream_since timestamptz;
