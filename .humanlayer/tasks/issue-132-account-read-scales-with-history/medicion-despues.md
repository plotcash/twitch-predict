# GET /api/plot/v1/account (commit 18743b4)

2 viewer positions, 300 positions of other wallets, 30 sequential requests after 3 warm-up requests. RPC ms is the simulated latency of each RPC call. SQL ms/req adds up the time of every query, which may overlap. Accounts read counts keys of batched and single reads plus accounts returned by getProgramAccounts.

Command: `bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30`

| Markets | RPC ms | p50 ms | p95 ms | max ms | SQL/req | SQL ms/req | getMultipleAccounts/req | getProgramAccounts/req | getAccountInfo/req | Accounts read/req |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 | 0 | 6.9 | 9.3 | 9.3 | 2.0 | 2.4 | 1.0 | 1.0 | 0.0 | 5.0 |
| 100 | 100 | 207.1 | 210.4 | 211.7 | 2.0 | 3.0 | 1.0 | 1.0 | 0.0 | 5.0 |
| 200 | 0 | 7.5 | 9.4 | 14.2 | 2.0 | 2.7 | 1.0 | 1.0 | 0.0 | 5.0 |
| 200 | 100 | 209.1 | 213.7 | 214.6 | 2.0 | 3.3 | 1.0 | 1.0 | 0.0 | 5.0 |
