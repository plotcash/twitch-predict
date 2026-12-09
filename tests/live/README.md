# Live suite (plot.cash)

`npm run test:live` runs a market with bets on only one side, from creation to refund, against a deployed Plot, with two real signed-in browsers:

1. The streamer creates a Sí/No market.
2. The viewer bets `PLOT_LIVE_AMOUNT` PLOT on Sí with the Crossmint wallet.
3. The bet appears in My bets.
4. The streamer closes betting. Only Sí has bets, so the market is canceled without picking a winner.
5. The worker sends the viewer's full refund, with no action in the app; both fees are 0.

Resolving with a winner needs a second bettor on No: the PLOT flow does not cover it, the [Byte flow](#byte-flow-usdc--bounties) does, with a second Plot viewer account as the counterparty.

The test spends devnet PLOT and sponsor rent (each new position is about 0.00057 SOL), so it never runs in `npm run test:e2e` or CI.

## Setup

The suite runs unattended: each role signs in by itself through Plot's `Continue with Google or email` with the code Crossmint emails, answers Crossmint's "Confirm it's you" the same way, and a bettor short of USDC buys it in the app with the Crossmint staging test card. What it needs is the accounts file below. Without it, each role must already be signed in in its browser.

### Accounts file

`~/.plot-live/accounts.json` (another path with `PLOT_LIVE_ACCOUNTS`) names the email each role signs in with and the IMAP mailbox where Crossmint's codes for those emails arrive. It holds a mailbox password, so it lives outside the repository and must be `chmod 600`: the suite refuses it otherwise, and never prints its values or the codes.

The chosen mailbox is the Gmail account of the `counter` account, read over IMAP with an app password. Each role signs in with a `+` alias of that address, so every code lands in the same inbox:

```json
{
  "inbox": {"host": "imap.gmail.com", "port": 993, "user": "<gmail user>@gmail.com", "password": "<app password>"},
  "emails": {"streamer": "<gmail user>+streamer@gmail.com", "viewer": "<gmail user>+viewer@gmail.com", "counter": "<gmail user>+counter@gmail.com"}
}
```

- The app password comes from the Google account's security settings (it needs 2-Step Verification) and goes only in this file. Gmail serves IMAP by default; if a code lands in Spam, a filter for Crossmint's sender with "Never send it to Spam" keeps it in `INBOX`.
- **Limit of Crossmint for Gmail:** for an address ending in `@gmail.com` without `+`, Crossmint's sign-in modal replaces the code submit with "Continue with Google", so that account can only sign in with Google, which the suite cannot drive. Name a `+` alias for every role, or give a role that uses a plain Gmail address an already signed-in browser (`PLOT_<ROLE>_CDP`, like the streamer through `live-browsers` or the relay). Leave that role out of `emails`.
- Each alias must be the email its Plot account signs in with: the streamer's account is the one linked to the Twitch channel. The local part before `+` is the Gmail user; the alias after it names the role (`counter` can use the one it was created with).
- `inbox` also takes `secure` (default `true`) and `mailbox` (default `INBOX`). Any other IMAP mailbox works the same way.
- Without `inbox`, the file only names the emails: each role still signs in by itself, and waits up to 10 minutes for the code that whoever reads the mailbox (a person, or an agent with the mailbox open) writes to `PLOT_LIVE_OTP_FILE`. A file older than the request is ignored. Like the accounts file, it has to live outside the repository and be readable only by its owner (write it with `umask 077`): otherwise the suite fails and discards the code.
- A role with no email still works with a session that is already valid; if it is signed out, the suite fails naming the missing `emails.<role>`.

### Browsers

**Recommended: `live-browsers`.** `live-browsers run -- npm run test:live` opens two dedicated Chrome profiles (streamer on `:9401`, viewer on `:9402`) and sets `PLOT_STREAMER_CDP` and `PLOT_VIEWER_CDP`. The counterparty uses its own Playwright profile, `~/.plot-live/counter`, which the suite creates and signs in on the first run; `PLOT_COUNTER_CDP` points it to a third browser instead.

**Your own browsers through the relay.** Turn on remote debugging in each browser (`chrome://inspect/#remote-debugging`): one browser for the streamer, the other for a viewer with PLOT balance (the suite signs each one in when the accounts file names its email). By default that is Dia as the streamer and Chrome as the viewer. Then, in one terminal:

```sh
npm run cdp:relay
```

Each browser shows "Allow debugging connection?" once: approve it. The relay keeps that connection open (Dia on `:9401`, Chrome on `:9402`) and lends it to one run at a time, so the suite never asks again until a browser restarts or you stop the relay. In another terminal:

```sh
PLOT_STREAMER_CDP=http://127.0.0.1:9401 PLOT_VIEWER_CDP=http://127.0.0.1:9402 PLOT_LIVE_RUNS=3 npm run test:live
```

For other browsers, use `RELAY_BROWSERS="App name=port=path to DevToolsActivePort,..."`.

A `PLOT_*_CDP` value may also be the browser's `ws://` endpoint, for a browser that serves no `/json/version` (Aside writes the port and path in `~/Library/Application Support/Aside/DevToolsActivePort`): `PLOT_STREAMER_CDP="ws://127.0.0.1:$(sed -n 1p "$f")$(sed -n 2p "$f")"` with `f` that file. Aside asks "Allow remote debugging?" for each new connection, and the connection waits (up to 5 minutes) until someone allows it.

**Dedicated profiles.** Without `PLOT_*_CDP`, each role uses its own Playwright profile in `~/.plot-live/` (change it with `PLOT_LIVE_PROFILES`; `PLOT_LIVE_HEADED=1` to watch; `PLOT_LIVE_CHANNEL=chrome` to use the installed Chrome instead of Playwright's Chromium), created and signed in by the suite. `npm run test:live:login` opens those profiles to sign in by hand, only for a role the accounts file does not name.

**Expired session or new device.** A role whose session expired, or an empty profile, signs in again when the suite opens it. The same goes for a wallet session that ended while Plot's stayed (the Sections nav shows, with "Your wallet session ended. Sign in again to bet."): the suite taps "Sign in again" and signs in with the email code. It checks when it opens the role, once the markets panel has shown the wallet's state (the notice, a market to bet on, an empty feed or an error), and again before each bet, before waiting for Sí to enable: Plot keeps every bet button disabled while the wallet is read-only. Opening Crossmint's modal swaps that notice for "Connecting your Plot wallet…", so the role counts as signed in only once the modal is gone, the notice did not come back and the wallet stopped connecting, twice in a row. On a new device Crossmint asks for an emailed code ("Confirm it's you") before the first transaction: the suite taps "Send code" and types the code from the role's mailbox. Without an email for that role, it reads the code from the file named by `PLOT_LIVE_OTP_FILE` (outside the repository).

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `PLOT_LIVE_URL` | `https://plot.cash` | Deployment to test |
| `PLOT_LIVE_RUNS` | `1` | How many full lifecycles to run in a row |
| `PLOT_LIVE_AMOUNT` | `50` | PLOT per bet, at least 50: below that each 2% fee rounds down to 0 and the refund proves nothing |
| `PLOT_LIVE_WINDOW` | `120` | Betting window in seconds. It must leave time to place the bet; the streamer closes early |

The JSON report (`test-results/plot-live.json`) records how long each step took, and lists the bet's requests in `bet-requests.txt` (prepare, Crossmint, submit) with their latency.

## Byte flow (USDC + bounties)

`tests/live/byte-live.live.ts` runs Byte USDC markets end to end once plot.cash creates them with `PLOT_MARKET_PROVIDER=byte-usdc-devnet`. Two tests run in series on the same browsers:

1. **`byte market resolves and pays: …`** The streamer creates market A, which must be listed with `providerId: 'byte-usdc-devnet'`, a non-null `venue` (its `pm_…` link; after 90 s without it the suite annotates `byte-link-failure`, a failure of Byte, and creates one more market; a second unlinked market fails with `the Byte market must be linked to a pm_… (venue is null), twice in a row`) and `chainStatus: 'open'`. The viewer adds a bounty to Sí, bets `PLOT_LIVE_BYTE_AMOUNT` USDC on Sí from the managed wallet, and the counterparty, a second Plot account in its own browser, bets `PLOT_LIVE_BYTE_COUNTER_AMOUNT` USDC on No from its managed wallet, the same way. The suite waits until Byte counts the bet on No, the streamer closes, waits for "Bets closed" (Byte keeps its window open until it ends) and confirms Sí. In My bets: Sí `Won` and No `Lost`, `Your net profit`, `Your bet`, `Total payout (includes stake)` and `Net` in USDC with net = payout − bet and net > 0, `Paid to your wallet` (up to 12 minutes) and the bounty `paid out by Byte`. The counterparty's My bets shows No `Lost`, `Your net loss`, its bet and `Total payout (includes stake)` `0 USDC`.

Every bet, bounty and top-up goes through plot.cash with the accounts' managed (Swig) wallets, as a user would: no wallet outside Plot signs anything. So a passing run is also the evidence that Byte takes a Plot managed wallet as bettor and as bounty backer.
2. **`byte market voids and refunds: …`** The streamer creates market B. The viewer notes its USDC balance, adds a bounty to Sí and bets on Sí. Only Sí has bets, so closing cancels the market: `Canceled · every bet was refunded`, and in My bets `Voided`, `Bet refunded · No gain or loss`, `Total payout (refund)` = the bet, `Net` `0 USDC`, `Refunded to your wallet` and the bounty `refunded to backers · market voided`. The viewer's USDC balance must return to the noted value within 10 minutes.

An alert in the `Add bounty` or `Confirm bet` sheet (bounties closed, outside the limits, not enough USDC) fails the test with its text before submitting.

Each test has 25 minutes. Run only the Byte flow, through the relay:

```sh
PLOT_STREAMER_CDP=http://127.0.0.1:9401 PLOT_VIEWER_CDP=http://127.0.0.1:9402 npm run test:live -- byte-live
```

Before each market, every bettor tops up in Balance what it lacks (see [Buying USDC](#buying-usdc)), so the purchase never eats into the betting window. The counterparty uses the `counter` profile (`~/.plot-live/counter`, created and signed in with `emails.counter`) unless `PLOT_COUNTER_CDP` points to a third browser (add it to the relay with `RELAY_BROWSERS`).

If A fails, B does not run in that run (the tests are serial). To run only B, add `-g "voids"`.

### Byte options

Checked when the spec loads (also with `--list`): an invalid value fails naming the variable and its rule.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PLOT_LIVE_BYTE_AMOUNT` | `1` | USDC the viewer bets, at least 0.1 with up to 6 decimals |
| `PLOT_LIVE_BYTE_COUNTER_AMOUNT` | `1` | USDC the counterparty bets on No, same rule |
| `PLOT_LIVE_BYTE_BOUNTY` | empty = the `Min` of the `Add bounty` sheet | USDC bounty on Sí, same rule when set |
| `PLOT_LIVE_BYTE_WINDOW` | `300` | Betting window in seconds, a whole number from 60 to 1800. Byte only takes bounties more than 135 s before the close |
| `PLOT_COUNTER_CDP` | unset | CDP URL of the counterparty's browser. Unset: the `counter` profile, signed in with `emails.counter`. Without a profile or that email, the resolution test is skipped |
| `PLOT_COUNTER_APP` | unset | macOS app to bring forward for the counterparty's CDP approval, like `PLOT_VIEWER_APP` |

### Preparing the accounts

- **Viewer:** a Plot account that signs in with email (the card purchase needs it), named in `emails.viewer`.
- **Counterparty:** a second Plot viewer account (not the viewer's) that signs in with email, named in `emails.counter`. It needs no SOL: Plot sponsors the fees.

Neither needs USDC beforehand: the suite buys what is missing, once each account has passed Crossmint's identity check. Crossmint staging asks a new account to verify itself with Persona ("One quick check", with biometric consent) before its first card payment, and the suite never answers it, since that consent is the account owner's: it fails at once with `the <who> card checkout asks for Crossmint's identity check (Persona), which the suite never answers: fund this account with devnet USDC from https://faucet.circle.com …` and saves the checkout screenshot. This is a limit of Crossmint staging for new accounts. Pass the check once by hand per account, or fund the managed wallets beforehand with devnet USDC from Circle's faucet (`https://faucet.circle.com`, Solana Devnet, 20 USDC per request and one request every 2 hours): with enough USDC the suite buys nothing. A managed wallet that was never used has no account on-chain, and the faucet then shows `Tokens sent` without crediting it: send it a little devnet SOL first (`https://faucet.solana.com`) and check the balance on-chain.

### Devnet funds per full run (A + B, defaults)

| Account | Needs before | Spends | Gets back |
| --- | --- | --- | --- |
| Viewer (managed wallet) | about 2 USDC + 2 × the minimum bounty | 2 bets + 2 bounties | both bets, B's bounty, A's bounty (Sí wins) and the counterparty's bet minus what Byte keeps |
| Counterparty (managed wallet) | about 1 USDC, bought by the suite if missing | 1 bet | nothing (it loses) |
| Plot sponsor | SOL | rent of three `bet` accounts (two of the viewer, one of the counterparty) and the fees | — |

### Buying USDC

Before creating each market, the suite reads each bettor's USDC balance. The viewer needs its bet plus its bounty (at most the bet, since Byte caps a side's bounties at volume ÷ options); the counterparty, its bet. A bettor short of that opens Balance (`/app#balance`), picks the smallest `Buy N USDC by card` amount that covers the gap and pays the Crossmint staging checkout with its test card (`4242 4242 4242 4242`, a future expiry, any CVC), as a user would, then waits up to 10 minutes for `Your N USDC arrived.` It logs `[live] the viewer has … and needs …: buying N USDC by card` and annotates `top-up`.

If the bet sheet still asks for `Add … USDC by card`, the suite pays that checkout the same way before the market closes. If B tops up there, it reads the USDC the top-up delivers from the `Pay by card` sheet (`You need … more USDC`) and expects the balance to return to the noted value plus that amount.

When a checkout cannot be paid, the error lists what the checkout showed (field names and placeholders, never values) and saves `checkout-<who>.png` in the test's output folder.

### Which flow runs

The provider is read from the market each spec creates, so `npm run test:live` runs both specs and one of them ends skipped:

- plot.cash creates PLOT markets: the Byte tests end with `Byte flow skipped: plot.cash created a solana-devnet market (PLOT_MARKET_PROVIDER is not byte-usdc-devnet)`. The empty market cancels itself at the close.
- plot.cash creates Byte markets: the PLOT test ends with `PLOT flow skipped: plot.cash created a byte-usdc-devnet market; run byte-live instead`.
- Without `PLOT_COUNTER_CDP`, the `counter` profile or `emails.counter`, the resolution test ends before creating a market with `Byte resolution skipped: no counterparty to bet on No (set emails.counter in the live accounts file, or PLOT_COUNTER_CDP)`, and the void test runs.
- With `PLOT_BYTE_INCENTIVES` off, the bounty steps are skipped with the annotation `bounty: skipped (PLOT_BYTE_INCENTIVES is off)` and the rest runs.

Like the PLOT flow, it spends devnet funds, so it never runs in `npm run test:e2e` or CI. The JSON report (`test-results/plot-live.json`) records each step's duration and the annotations `byte-market` (the Byte market account), `top-up` (who bought USDC) and `new-device` (who answered Crossmint's emailed code).

### Evidence

`PLOT_LIVE_EVIDENCE=<folder>` saves each window's screenshot after every test, skipping a window still on the sign-in form so no email lands in it. A run with its evidence in `.humanlayer/tasks/`:

```sh
dir=.humanlayer/tasks/live-byte-$(date +%F)
mkdir -p "$dir" && PLOT_LIVE_EVIDENCE="$dir" live-browsers run -- npm run test:live -- byte-live 2>&1 | tee "$dir/run.txt"; cp test-results/plot-live.json "$dir/"
```
