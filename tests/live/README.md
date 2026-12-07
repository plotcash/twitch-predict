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

**Recommended: your own browsers through the relay.** Turn on remote debugging in each browser (`chrome://inspect/#remote-debugging`) and sign in on plot.cash: one browser as the streamer, the other as a viewer with PLOT balance. By default that is Dia as the streamer and Chrome as the viewer. Then, in one terminal:

```sh
npm run cdp:relay
```

Each browser shows "Allow debugging connection?" once: approve it. The relay keeps that connection open (Dia on `:9401`, Chrome on `:9402`) and lends it to one run at a time, so the suite never asks again until a browser restarts or you stop the relay. In another terminal:

```sh
PLOT_STREAMER_CDP=http://127.0.0.1:9401 PLOT_VIEWER_CDP=http://127.0.0.1:9402 PLOT_LIVE_RUNS=3 npm run test:live
```

For other browsers, use `RELAY_BROWSERS="App name=port=path to DevToolsActivePort,..."`.

**Alternative: dedicated profiles.** Run `npm run test:live:login` once, sign in in the `[streamer]`, `[viewer]` and `[counter]` windows (the last one, a second viewer account, only for the Byte flow; skip it with `PLOT_LIVE_LOGIN_ROLES=streamer,viewer`), and close them. Without `PLOT_*_CDP`, the suite uses those profiles (`~/.plot-live/`, change it with `PLOT_LIVE_PROFILES`; `PLOT_LIVE_HEADED=1` to watch). Google may refuse sign-in in a browser driven by Playwright; use email sign-in there.

**First bet on a new device.** Crossmint asks for a code it emails ("Confirm it's you"). The suite taps "Send code" itself and waits up to five minutes. Type the code in the viewer window, or write it to the file named by `PLOT_LIVE_OTP_FILE` (outside the repository) and the suite types it. Later runs with that profile do not ask.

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

1. **`byte market resolves and pays: …`** The streamer creates market A, which must be listed with `providerId: 'byte-usdc-devnet'`, a non-null `venue` (its `pm_…` link; after 90 s without it the test fails with `the Byte market must be linked to a pm_… (venue is null)`) and `chainStatus: 'open'`. The viewer adds a bounty to Sí, bets `PLOT_LIVE_BYTE_AMOUNT` USDC on Sí from the managed wallet, and the counterparty, a second Plot account in its own browser, bets `PLOT_LIVE_BYTE_COUNTER_AMOUNT` USDC on No from its managed wallet, the same way (with a card top-up if it lacks USDC). The suite waits until Byte counts the bet on No, the streamer closes, waits for "Bets closed" (Byte keeps its window open until it ends) and confirms Sí. In My bets: Sí `Won` and No `Lost`, `Your net profit`, `Your bet`, `Total payout (includes stake)` and `Net` in USDC with net = payout − bet and net > 0, `Paid to your wallet` (up to 12 minutes) and the bounty `paid out by Byte`. The counterparty's My bets shows No `Lost`, `Your net loss`, its bet and `Total payout (includes stake)` `0 USDC`.

Every bet, bounty and top-up goes through plot.cash with the accounts' managed (Swig) wallets, as a user would: no wallet outside Plot signs anything. So a passing run is also the evidence that Byte takes a Plot managed wallet as bettor and as bounty backer.
2. **`byte market voids and refunds: …`** The streamer creates market B. The viewer notes its USDC balance, adds a bounty to Sí and bets on Sí. Only Sí has bets, so closing cancels the market: `Canceled · every bet was refunded`, and in My bets `Voided`, `Bet refunded · No gain or loss`, `Total payout (refund)` = the bet, `Net` `0 USDC`, `Refunded to your wallet` and the bounty `refunded to backers · market voided`. The viewer's USDC balance must return to the noted value within 10 minutes.

An alert in the `Add bounty` or `Confirm bet` sheet (bounties closed, outside the limits, not enough USDC) fails the test with its text before submitting.

Each test has 25 minutes. Run only the Byte flow, through the relay:

```sh
PLOT_STREAMER_CDP=http://127.0.0.1:9401 PLOT_VIEWER_CDP=http://127.0.0.1:9402 npm run test:live -- byte-live
```

The counterparty uses the `counter` profile of `npm run test:live:login` (`~/.plot-live/counter`) unless `PLOT_COUNTER_CDP` points to a third browser (add it to the relay with `RELAY_BROWSERS`).

If A fails, B does not run in that run (the tests are serial). To run only B, add `-g "voids"`.

### Byte options

Checked when the spec loads (also with `--list`): an invalid value fails naming the variable and its rule.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PLOT_LIVE_BYTE_AMOUNT` | `1` | USDC the viewer bets, at least 0.1 with up to 6 decimals |
| `PLOT_LIVE_BYTE_COUNTER_AMOUNT` | `1` | USDC the counterparty bets on No, same rule |
| `PLOT_LIVE_BYTE_BOUNTY` | empty = the `Min` of the `Add bounty` sheet | USDC bounty on Sí, same rule when set |
| `PLOT_LIVE_BYTE_WINDOW` | `300` | Betting window in seconds, a whole number from 60 to 1800. Byte only takes bounties more than 135 s before the close |
| `PLOT_COUNTER_CDP` | unset | CDP URL of the counterparty's browser. Unset: the `counter` profile. Without either, the resolution test is skipped |
| `PLOT_COUNTER_APP` | unset | macOS app to bring forward for the counterparty's CDP approval, like `PLOT_VIEWER_APP` |

### Preparing the accounts

- **Viewer:** signed in on plot.cash with email (the card top-up needs it) and a managed wallet with USDC, or ready to top up.
- **Counterparty:** a second Plot viewer account (not the viewer's), signed in with email in the `counter` profile or the `PLOT_COUNTER_CDP` browser. Its managed wallet needs USDC, or it tops up by card in its window when the sheet asks. It needs no SOL: Plot sponsors the fees.

### Devnet funds per full run (A + B, defaults)

| Account | Needs before | Spends | Gets back |
| --- | --- | --- | --- |
| Viewer (managed wallet) | about 2 USDC + 2 × the minimum bounty | 2 bets + 2 bounties | both bets, B's bounty, A's bounty (Sí wins) and the counterparty's bet minus what Byte keeps |
| Counterparty (managed wallet) | about 1 USDC, or a card top-up | 1 bet | nothing (it loses) |
| Plot sponsor | SOL | rent of three `bet` accounts (two of the viewer, one of the counterparty) and the fees | — |

### Topping up by card

When the viewer or the counterparty has less USDC than the bet, the sheet shows `Add … USDC by card`. The suite taps it, prints `[live] the viewer needs USDC: finish the Crossmint card checkout in the viewer window` (or `counterparty`) once, and waits for `Your USDC arrived.` until the market closes. Finish the Crossmint staging checkout in that window with its test card (`4242 4242 4242 4242`, any future expiry date and any CVC). To test the top-up, raise `PLOT_LIVE_BYTE_WINDOW` (for example to `900`) so there is time to pay. If B tops up, it reads the USDC the top-up delivers from the `Pay by card` sheet (`You need … more USDC`) and expects the balance to return to the noted value plus that amount.

### Which flow runs

The provider is read from the market each spec creates, so `npm run test:live` runs both specs and one of them ends skipped:

- plot.cash creates PLOT markets: the Byte tests end with `Byte flow skipped: plot.cash created a solana-devnet market (PLOT_MARKET_PROVIDER is not byte-usdc-devnet)`. The empty market cancels itself at the close.
- plot.cash creates Byte markets: the PLOT test ends with `PLOT flow skipped: plot.cash created a byte-usdc-devnet market; run byte-live instead`.
- Without `PLOT_COUNTER_CDP` or the `counter` profile, the resolution test ends before creating a market with `Byte resolution skipped: sign in a second Plot viewer account to bet on No (PLOT_COUNTER_CDP, or the counter profile of npm run test:live:login)`, and the void test runs.
- With `PLOT_BYTE_INCENTIVES` off, the bounty steps are skipped with the annotation `bounty: skipped (PLOT_BYTE_INCENTIVES is off)` and the rest runs.

Like the PLOT flow, it spends devnet funds, so it never runs in `npm run test:e2e` or CI. The JSON report (`test-results/plot-live.json`) records each step's duration and the annotations `byte-market` (the Byte market account) and `top-up` (who topped up).
