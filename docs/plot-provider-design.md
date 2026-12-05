# PLOT provider and removal of legacy state

Approved design: start identity storage empty. No backfill from `points`.

The API applies SQL migrations before listening. Accounts, sessions, linked identities,
streamer roles and the shared followed-channel list start empty. Existing tokens stop
working. Users sign in again and reconnect the same wallet and Twitch identity.
Operators grant streamer permissions to the new account IDs; streamers enable chat
again. No Points or Byte balances, bets or markets become PLOT.

PLOT markets, projections, command reservations, payment orders, receipts and the
separate sponsor database survive the cut. Positions and token balances belong to the
wallet, not the application's account ID. Preserve the program, mint, namespace and
Crossmint project. A new account must prove control of the same wallet to recover
pending payments or intents. Recovery preserves original receipt keys and checks
existing transactions before permitting any retry.

SQL repositories replace aggregate documents for identity, authentication, bot state,
waitlist and worker status. Configuration and package requests use in-memory
configuration; they perform no database or RPC calls. Other routes load only the actor
or state they need. The public market list joins streamer labels without loading all
accounts. Preserve the shared three-second market cache if it reaches main.

One provider factory serves the API and worker. `PLOT_MARKET_PROVIDER` selects the
implementation; Solana devnet with PLOT is the only production implementation.
Valid IDs: `solana-devnet` (default) and `byte-usdc-devnet` (see `BYTE_MARKETS.md`).
Provider-neutral reads, actions, asset metadata and execution requests isolate
Solana signing, transaction construction, verification and sponsor policies. Clients
support Solana signing, server execution and an authorization handoff. A new native
signing protocol needs a client bridge; an external provider using these modes needs
only an adapter and configuration. Provider changes do not automatically migrate
positions between chains.

Retire Points, Byte, their off-chain proposals, routes, entrypoints, tests and fixtures.
Keep mobile authentication, PLOT betting/funding/claims, streamer management and
shared links. Demo screens use explicit sample types and never transact. The worker
keeps independent reconciliation and chat loops, leases and durable idempotency.

Validation: disposable PostgreSQL, a provider without Solana dependencies, existing
PLOT transaction checks, `npm run check`, and Playwright at 360 and 320 pixels.
Open a PR against main. Deployment and the production cut are manual; do not access
production as part of implementation.

## Manual cutover

Pause API/worker together, take the usual backup, and retain PLOT tables and the
sponsor database. Keep namespace, program, mint, authority keys and Crossmint project
unchanged. The numbered migration runner creates empty identity tables before the API
listens; it does not import `points`, existing account_roles, or old login flows.
Active sessions, linked wallets/Google/Twitch, streamer grants, followed channels,
bot enablement and in-flight OAuth are lost. Users sign in again and reconnect the
original wallet; operators grant `identity_roles` to the new account IDs, restore the
shared followed-channel list, and streamers authorize/enable chat again. Bot app
permission can be rediscovered from Twitch's verified authorization endpoint.

Do not delete PLOT payment orders, receipts, market projections, command reservations
or sponsor intents. Existing wallet token accounts and positions are unaffected.
A different wallet cannot claim them. Losing access to the original wallet is not
repaired by a new application account. Pending operation recovery checks the current
verified wallet against the original persisted wallet, preserving the old user ID,
intent ID and receipt key. Keep browser recovery storage until pending operations are
settled; operators must reconcile ambiguous payments rather than issue another credit.
The legacy documents can be archived/deleted manually after the cut; application
runtime does not read them. The waitlist migration alone copies its old contact rows.

## Alternative provider contract

Implement `MarketProvider` and add it to the single factory selected by
`PLOT_MARKET_PROVIDER`. Supply asset metadata, canonical market identities, nullable
finalized market/account views, packages, durable actions and payment recovery, and
idempotent create/read/lock/resolve/cancel lifecycle methods. Preserve integer amounts
as decimal strings. Authenticate every mutation using the verified actor, enforce
wallet ownership, retain request fingerprints and reconcile ambiguous submissions.
Never retry an uncertain financial command with a new ID.

Execution metadata selects the Solana signing bridge or the generic server/handoff
client. Handoffs require HTTPS and an explicit origin allowlist. A provider supporting
a new native signature protocol additionally needs a signing bridge. Changing
providers does not transfer funds or positions between chains; arrange that separately.

## Local validation

Use `PLOT_TEST_DATABASE_URL` for a disposable local PostgreSQL database. Tests never
fall back to DATABASE_URL or production/staging credentials. Run `npm run check` and
`INSTABOX_HEADLESS=1 npm run test:e2e` with that variable. Live chain tests remain
explicit opt-ins; fixture tests do not send transactions.

## Purchase catalog and asset amounts

The mobile app reads the asset symbol and decimal scale from `/api/plot/v1/config`.
It converts displayed bet amounts to integer base units before submission. External
providers publish `offers` with an id, an amount in base units, and payment methods
with an id, label, and display price. Solana publishes the same catalog and retains
its existing quote and signature checks.

External providers handle `purchase.start` with the selected offer, method and
idempotency key, then return an execution id and status. The UI saves the key before
sending the request. `purchase.get` returns the current status for the authenticated
wallet and execution id. Providers must validate the offer and method server-side,
bind the idempotency key to the original terms, and report confirmation only after
the credit is applied. A hosted checkout uses an HTTPS URL on a configured handoff
origin. The payment button and status check work across reloads.
