# 02a Research: PLOT account read (questions A1-A3). Current state only.

## 1. GET /api/plot/v1/account end to end
- Handler: src/cloud/provider-router.ts:31-45. Flow: actor(req) resolves the session (:28,:33); no verified wallet -> 403 ProviderError (:34); optional ?providerId (:35) picks providers.get(id), else `plot` (:36).
- Single SQL (:37-40), params [namespace, target.config.id]:
  `SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2`
  No phase filter, no LIMIT, no ORDER BY, no wallet filter: every market of that provider, ever created. Passed whole to `target.account(user.wallet, rows)` (:41).
- Any error -> 401 (SessionError) / 400 (Zod) / 503 otherwise, body {error:'Account unavailable'} (:43).
- PLOT account wiring: src/markets/solana-provider.ts:122 `account:(wallet,markets)=>chain.account(wallet,markets)`; chain = SolanaPlotAdapter (src/cloud/plot/runtime.ts:81-82, testRpcTransport).

## 2. SolanaPlotAdapter.account (src/cloud/plot/solana.ts:151-172)
Per request, with N = markets returned by the query:
- Config check: assertConfigForRead (:153, :61): 1 getAccountInfo of the Config PDA, cached 60 s (configVerifiedAt), so usually 0.
- DB queries per market: 1 (bindings, :154 -> runtime.ts:82 `SELECT outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3`; throws 'Unknown market' if missing). Run in parallel with Promise.all (:154) over pool.query; Database pool max default 5 (src/cloud/database.ts:24). Plus the 1 router query. Total DB = N+1.
- Binding identity recomputed per market with twitchMarketHash and compared (:154).
- On-chain accounts: 1 + 2N, in ONE this.many() call (:156): [wallet Token-2022 ATA, N Market PDAs, N Position PDAs (seeds 'position',market,owner; :18)]. Config adds 1 more (single read) when not cached.
- Transport: finalizedRpcTransport.accounts (:235): chunks of 100 keys, getMultipleAccountsInfo(..., 'finalized'), chunks awaited SERIALLY in a for loop. RPC calls = ceil((1+2N)/100). Fallback when transport has no `accounts`: Promise.all of single getAccountInfo (:93). Commitment: 'finalized' (:233,:235). No timeout, retry or cache around it.
- Parsing, sequential in-memory (:160-170): parseMarket (:85-92; Market >=449 bytes, config/seed match, option count 2-6, state<=3). Market not on chain -> MarketNotInitializedError -> skipped (:162). Position absent -> skipped (:164). Position checks (:165): initialized, market, owner, option<count, claimed in {0,1}; any mismatch throws and the whole account fails.
- Balance (:157-158): ATA data.readBigUInt64LE(64); validates owner TOKEN_2022, len>=165, mint, owner, state byte 108 in {1,2}; absent -> '0'.
- Per position output (:159,:169): marketId `broadcaster:prediction`, optionId (via option hash vs binding.optionHashes), optionIndex, sequence (u64 @82), stake (u64 @74), payout, claimed (byte 90), chainStatus phase from Market state byte 446 (0 open,1 locked,2 resolved,3 canceled). Returns {wallet,balance,positions,readStatus:'finalized'}.
- payout (:174-181): canceled -> stake; resolved -> winning option: stake*net/totals[winner] (net u64 @370, totals @314+8*winner), loser 0n, total==0 throws; open/locked -> null. "Won/lost" is derived by client from payout/optionIndex vs market winner; "total payout incl. stake" and net P/L are NOT computed here (only stake, payout, claimed returned). Not found: server-side net P/L.
- In DB already: market phase, winner, outcomes, closes_at, timeout_at, wallet(streamer), provider_id, chain_settled_at (migr. 013), provider_market_id, plus chain views in plot_market_views (migr. 025; written by src/markets/views.ts:37-50, one batched read per provider/cycle, used by /markets not by /account). Only on-chain: wallet balance, each Position (option, stake, sequence, claimed) and per-wallet payout. Not in DB: any per-wallet position or claimed flag.

## 3. On-chain accounts and local records
- PDAs (solana.ts:16-19): config ['config']; mintAuthority; payment ['payment',config,key]; market ['market',config,identity32]; position ['position',market,owner]; owner's Token-2022 ATA (:20).
- Position layout (programs/plot/onchain/src/lib.rs:539-548, 92 bytes; checks in solana.ts:165,238): disc 0-7, initialized 8, market 9-40, owner 41-72, option 73, stake 74-81, sequence 82-89, claimed 90, bump 91.
- After claiming/losing the account is NOT closed: pay_position sets p.claimed=true (lib.rs:331,340); no close constraint found in the program. Positions stay forever, so each one still costs a Position PDA slot in the batch. Losers settle with amount 0 (lib.rs:336) and are also marked claimed.
- Local table of wallet participation: not found. plot_twitch_markets (migr. 002) has no per-wallet bets. plot_managed_intents (migr. 007: user_id, wallet, operation, accounts jsonb, status, signature; indexes only PK, UNIQUE(user_id,idempotency_key), partial unique on signature) is written by src/cloud/plot/managed-intents.ts:87-165 and is not read by the PLOT account path. No payouts/positions table in migrations.

## Numbers
- Router SQL: 1. Binding SQL: N, parallel (pool max 5). Accounts read: 2N+1 (+1 config, cached 60 s). Batch: 100 keys, serial chunks, 'finalized'. RPC calls: ceil((2N+1)/100). Example N=1000 -> 2001 keys -> 21 serial RPC calls; N=49 -> 99 keys -> 1.
- Cost grows with every market ever created for the provider, not with the wallet's participation.

## Testing patterns
- tests/plot-solana.test.ts:22-: `node:test` style; accounts built as Buffers in a Map<base58, AccountInfo> (Config 174 B, Market 449 B, Position 92 B, token 165 B), stub PlotSolanaTransport {account, send, sendMany}, binding stub `async()=>({identity,optionHashes})`. No DB, no real RPC.
- Counting pattern exists: a batching transport with `batches:number[]` and `singles` counter, asserts `batches == [5]` for 2 markets (1 token + 2 markets + 2 positions) and singles==1 (config only) (tests/plot-solana.test.ts, end of first test). Same pattern in the marketViews test (batches:string[][]).
- Router/DB level: no query-counting test located for /account (not searched beyond this file).
