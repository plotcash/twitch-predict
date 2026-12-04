# Live suite (plot.cash)

`npm run test:live` runs the whole lifecycle of a market against a deployed Plot, with two real signed-in browsers:

1. The streamer creates a Sí/No market.
2. The viewer bets `PLOT_LIVE_AMOUNT` PLOT on Sí with the Crossmint wallet.
3. The bet appears in My bets.
4. The streamer closes betting and resolves Sí.
5. The worker sends the viewer's payout, with no action in the app.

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

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `PLOT_LIVE_URL` | `https://plot.cash` | Deployment to test |
| `PLOT_LIVE_RUNS` | `1` | How many full lifecycles to run in a row |
| `PLOT_LIVE_AMOUNT` | `10` | PLOT per bet |
| `PLOT_LIVE_WINDOW` | `120` | Betting window in seconds. The program only resolves after the close time, so each run lasts at least this long |

The JSON report (`test-results/plot-live.json`) records how long each step took, and lists the bet's requests in `bet-requests.txt` (prepare, Crossmint, submit) with their latency.
