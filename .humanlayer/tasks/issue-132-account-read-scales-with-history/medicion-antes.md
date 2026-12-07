# GET /api/plot/v1/account (commit 803e1ee)

2 viewer positions, 300 positions of other wallets, 30 sequential requests after 3 warm-up requests. RPC ms is the simulated latency of each RPC call. SQL ms/req adds up the time of every query, which may overlap. Accounts read counts keys of batched and single reads plus accounts returned by getProgramAccounts.

Command: `bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30`

| Markets | RPC ms | p50 ms | p95 ms | max ms | SQL/req | SQL ms/req | getMultipleAccounts/req | getProgramAccounts/req | getAccountInfo/req | Accounts read/req |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 | 0 | 133.6 | 179.0 | 282.7 | 102.0 | 701.2 | 3.0 | 0.0 | 0.0 | 201.0 |
| 100 | 100 | 440.5 | 465.1 | 472.2 | 102.0 | 705.8 | 3.0 | 0.0 | 0.0 | 201.0 |
| 200 | 0 | 230.3 | 271.2 | 356.8 | 202.0 | 1758.0 | 5.0 | 0.0 | 0.0 | 401.0 |
| 200 | 100 | 667.2 | 697.6 | 723.6 | 202.0 | 1949.9 | 5.0 | 0.0 | 0.0 | 401.0 |
