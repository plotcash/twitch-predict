---
type: research-findings
task: issue-132-account-read-scales-with-history
sections: C (Q7), D (Q8)
---
# Q7 - authorizeMarket / recoverIntentOwner

## Hash
- `src/cloud/plot/identity.ts:3-8`: `plotIdentityHash(domain,parts)` = sha256( utf8(domain) || for each part: u32LE(len) || utf8(part) ) -> hex (64 chars).
- `twitchMarketHash(broadcaster,prediction)` = `plotIdentityHash('plot:market:v1',['twitch',broadcaster,prediction])` (identity.ts:8). Outcome hash: domain `plot:outcome:v1`, parts `[broadcaster,prediction,outcome]` (identity.ts:9).
- Only fields: Twitch broadcaster id, prediction id (+ outcome id for options). Not stored in any DB column: no `marketIdentity`/hash column in migrations (grep of migrations/ found none); it is always recomputed.

## authorizeMarket (`src/cloud/plot/runtime.ts:30-35`)
- Signature `(_userId, identity:Buffer)` -> boolean; userId is ignored. Operation arg exists in the type (sponsor-builder.ts:20) but is not used.
- Steps: `allMarkets()` (runtime.ts:30) runs `SELECT broadcaster,prediction,outcomes FROM plot_private.plot_twitch_markets WHERE namespace=$1` (no other filter, no LIMIT, loads every market of the namespace); then JS `.find(m=>twitchMarketHash(m.broadcaster,m.prediction)===identity.toString('hex'))` (runtime.ts:33) = one sha256 per row until a hit (linear scan). No match -> false. Match -> `chain.marketView(broadcaster,prediction)` (solana.ts:118, `market(...,true)` = on-chain read); throws -> false, else true (runtime.ts:34).
- Callers: only `createPlotSponsorBuilder` options, passed to `build` (runtime.ts:36) and `buildManaged` (runtime.ts:37). Invoked at `src/plot/sponsor-builder.ts:40` per request, after ownsWallet and params validation (params.marketIdentity must match /^[0-9a-f]{64}$/, sponsor-builder.ts:36-37; operations place_prediction and claim; add_incentive rejected at :26). Then builder derives PDAs and does `getMultipleAccountsInfo([config,market,position,mint,token],'confirmed')` (:43-44), so the market is read on-chain twice (marketView + this).
- Identifying a market in DB: `plot_private.plot_twitch_markets` PK (namespace,broadcaster,prediction) (migrations/002-plot-onchain.sql:14-18); unique index on provider_market_id (migrations/014-market-provider.sql:2-5, `provider_id` default 'solana-devnet'); other columns: wallet, outcomes jsonb, closes_at, timeout_at, phase, winner, source, created_at(010), title/outcome_labels(003), broadcaster_login/name(011), chain_settled_at(013), game_id(019, index), payouts_*(020), backed_outcome(021). No column or index on the hash.
- Client side: client sends `marketIdentity` taken from the read market (`src/plot/client-controller.ts:191,281,304`); the server's market list supplies it.

## recoverIntentOwner (`src/markets/solana-provider.ts:24-28`)
- Not market related. Input `(pool, table:'plot_sponsor_intents'|'plot_managed_intents', wallet, lookup {id}|{key})`. Query: `SELECT id,user_id FROM ${table} WHERE wallet=$1 AND (id|idempotency_key)=$2 ORDER BY created_at LIMIT 2`; >1 row -> ProviderError 409; returns first row or undefined. Does not use any market hash.
- Callers: solana-provider.ts:70 (key, `table`) and :73 (id, uuid); `src/markets/byte-provider.ts:308` and `src/markets/byte/incentives.ts:275` (both 'plot_managed_intents', by key). Imports at byte-provider.ts:20, incentives.ts:13.

## Testing patterns (Q7)
- `tests/plot-solana.test.ts:96-101`: fixed vector for twitchMarketHash('channel-123','prediction-456') = 6927e138... and derived market PDA.
- `tests/plot-sponsor-builder.test.ts:21-28`: authorizeMarket stubbed (`async()=>marketAllowed`), asserts 'Market not authorized'. No test of runtime.ts authorizeMarket itself (grep tests: none besides the stub). recoverIntentOwner: no direct test found by name (only exercised via providers).

# Q8 - Client scheduling

## Timers
- `poll(task,delay,firstDelay)` `src/ui/lib/poll.ts:5-16`: runs task, awaits it, then `setTimeout(delay())` after it finishes (no overlap); pauses while `document.hidden`, resumes on visibilitychange; catches task errors.
- Market feed loop: `src/ui/plot-market-panel.tsx:123-135`: `poll(load,()=>10000)`, restarts on `[controller,snapshot.wallet]`. `load`: if controller has wallet -> `controller.refresh(first?5000:0, found=>setSnapshot(found))` else `controller.loadPublic()`; `first` = `!loaded.current`, set after first result with wallet (:128-129).
- Pending-operation loop: plot-market-panel.tsx:137-153 `poll(check, checks<15?2000:10000, 1000)` only while an intent is pending (reconciles intents, then calls refresh via applyIntent client-controller.ts:268-271); :179 another poll same cadence; manual `refresh` at :121 (`controller.refresh()` max age 0).
- Other: `src/ui/mobile-app.tsx:44-52` `useSnapshot` polls `client.me()` every 10 s (points account `/me`, not PLOT account/markets); mobile-app.tsx:145 `poll(load, page==='wallet'?5000:10000)`; plot-streamer-manager.tsx:74 (3 s settling / 10 s). mobile-app.tsx:118 is not a scheduling call for markets/account (only the polls above).

## Call tree: `PlotClientController.refresh(marketsMaxAge=0,onMarkets)` (`src/plot/client-controller.ts:227-257`)
```
refresh
 no base -> snapshot; no active session -> loadPublic() = readMarkets() (:123-129)
 markets = (marketsRead && now-at < marketsMaxAge) ? marketsRead.done : readMarkets()   (:231)
   readMarkets (:132-141): PlotHttpReadClient.markets() = public feed (no ids); not awaited yet
 if onMarkets: markets.then(onMarkets(snapshot))  -> feed renders before account (:232)
 lanes (:236-240): per extra lane (Byte, only if config.execution==='solana', :174)
     due = never read || (had positions) || (failed and >=60s: LANE_RETRY_MS=60_000, :72)
     if !due: awaits `markets` and reads lane only if feed has a market with that providerId (:238)
     lane.account.read().catch(()=>null)
 Promise.all (:241-246) [ current.account.read() (default provider account), markets, currentIntent(...), lanes ]  -> all concurrent
 readExtraMarkets(wallet, marketIds of positions of all accounts) (:247, def :145-152)
     missing = unique ids w/o ',' not in marketsCache and not final in extraMarkets; chunks of 100 -> readClient().markets(chunk) (GET ?ids=a:b,c:d, plot-read-client.ts:22,70-71); chunk failure -> []; run in parallel; awaited AFTER account+markets finished
 stale-guard (:249: wallet changed or read<appliedRead -> return snapshot); then set accountCache, laneAccounts, laneReads (:250-256), intent
```
- Order: markets and account start in parallel; account read does not wait for markets (default lane); the extra-markets read depends on account positions (sequential after). Lane reads other than first/positions/failed retry depend on the feed (`markets`).
- What account read consumes of market data: nothing from the client feed to compute; the response positions carry `marketId` = `broadcaster:prediction` (solana.ts:169; PlotAccount type plot-account-client.ts:1). The controller uses those ids to find markets absent from the feed (feed = current/open set) so old/final bets render (client-controller.ts:144-151); `predictionAvailable(account,market)` (:222, :292) and `route` (:210-216) pair account lane with market via `market.providerId`. Positions from previous markets thus add to the `?ids=` request on every refresh until the market is final (`marketFinal(extraMarkets.get(id))` skip, :146); markets still unknown/without chain state are re-asked each refresh.
- `extraMarkets` cleared when wallet changes (:182). `loginWithSession` (:160-196) builds lanes and `PlotAccountClient` per lane (:174,178).

## Testing patterns (Q8)
- `tests/plot-client-extras.test.ts`: fake fetch with `idsCalls()` recorder; covers ids request once for final markets (:50), retried when no chain state (:63), failure of ?ids= (:73), not asked when in feed (:85), wallet change clears (:92), Byte lane read behaviour: first refresh only (:111), while positions (:124), every refresh when feed has Byte markets (:137), 60 s retry using fake timers (:152), after failure with positions (:170), no session (:180).
- Also `tests/byte-client.test.ts`, `byte-incentive-client.test.ts`, `byte-phantom-client.test.ts` use the controller refresh. `tests/poll.test.ts` for poll. UI: `tests/mobile-responsive.e2e.ts`, `phantom-mobile-deeplink.e2e.ts` (Playwright). No test asserting 10 s interval in plot-market-panel found.
