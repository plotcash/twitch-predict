# CoinGecko fixtures

Responses recorded on 2026-12-09, trimmed to a few entries each. No API key was used or recorded.

- `simple-price`, `market-chart-range`, `coins-markets` and `search` come from `https://api.coingecko.com/api/v3` without a key.
- The `onchain-*` files come from the public GeckoTerminal API (`https://api.geckoterminal.com/api/v2`), which serves the same JSON:API bodies as CoinGecko's `/onchain` endpoints. The `/onchain` endpoints on `api.coingecko.com` answer 401 without a key.
- `onchain-search-pools-sol-spam` is the `query=SOL&network=solana` search. Its pools with the highest `reserve_in_usd` are spam: SOL at $74 to $104 against about $59.5 on CoinGecko, with 1 to 3 unique traders in the last hour.
