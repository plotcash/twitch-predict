# Live suite (plot.cash)

`npm run test:live` runs a market with bets on only one side, from creation to refund, against a deployed Plot, with two real signed-in browsers:

1. The streamer creates a Sí/No market.
2. The viewer bets `PLOT_LIVE_AMOUNT` PLOT on Sí with the Crossmint wallet.
3. The bet appears in My bets.
4. The streamer closes betting. Only Sí has bets, so the market is canceled without picking a winner.
5. The worker sends the viewer's full refund, with no action in the app; both fees are 0.

Resolving with a winner needs a second bettor on No, so this suite does not cover it.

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

**Alternative: dedicated profiles.** Run `npm run test:live:login` once, sign in in the `[streamer]` and `[viewer]` windows, and close them. Without `PLOT_*_CDP`, the suite uses those profiles (`~/.plot-live/`, change it with `PLOT_LIVE_PROFILES`; `PLOT_LIVE_HEADED=1` to watch). Google may refuse sign-in in a browser driven by Playwright; use email sign-in there.

**First bet on a new device.** Crossmint asks for a code it emails ("Confirm it's you"). The suite taps "Send code" itself and waits up to five minutes. Type the code in the viewer window, or write it to the file named by `PLOT_LIVE_OTP_FILE` (outside the repository) and the suite types it. Later runs with that profile do not ask.

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `PLOT_LIVE_URL` | `https://plot.cash` | Deployment to test |
| `PLOT_LIVE_RUNS` | `1` | How many full lifecycles to run in a row |
| `PLOT_LIVE_AMOUNT` | `50` | PLOT per bet, at least 50: below that each 2% fee rounds down to 0 and the refund proves nothing |
| `PLOT_LIVE_WINDOW` | `120` | Betting window in seconds. It must leave time to place the bet; the streamer closes early |

The JSON report (`test-results/plot-live.json`) records how long each step took, and lists the bet's requests in `bet-requests.txt` (prepare, Crossmint, submit) with their latency.
