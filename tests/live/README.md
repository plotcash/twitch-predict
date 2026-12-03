# Live suite (plot.cash)

`npm run test:live` runs the whole lifecycle of a market against a deployed Plot, with two real signed-in browsers:

1. The streamer creates a Sí/No market.
2. The viewer bets `PLOT_LIVE_AMOUNT` PLOT on Sí with the Crossmint wallet.
3. The bet appears in My bets.
4. The streamer closes betting and resolves Sí.
5. The viewer claims the payout.

The test spends devnet PLOT and sponsor rent (each new position is about 0.00057 SOL), so it never runs in `npm run test:e2e` or CI.

## Setup

**Recommended: dedicated profiles.** The first time, run `npm run test:live:login`. It opens two windows: sign in as the streamer in `[streamer]` and as a viewer with PLOT balance in `[viewer]`, then close both. The sessions are saved in `~/.plot-live/` (change it with `PLOT_LIVE_PROFILES`), and from then on `npm run test:live` uses them without asking anything. Add `PLOT_LIVE_HEADED=1` to watch the run.

**Alternative: your own browsers through CDP.** Start each browser with remote debugging on and sign in on plot.cash: one browser as the streamer, the other as a viewer with PLOT balance. Recent Chrome versions (and Dia) ask you to approve every remote debugging connection ("Allow debugging connection?"). On macOS, set `PLOT_STREAMER_APP=Dia` and `PLOT_VIEWER_APP="Google Chrome"` and the test brings each app to the front, so you see its prompt. Then pass each browser's DevTools WebSocket URL:

```sh
PLOT_STREAMER_CDP="ws://127.0.0.1:9222/devtools/browser/<id>" \
PLOT_VIEWER_CDP="ws://127.0.0.1:<port>/devtools/browser/<id>" \
PLOT_LIVE_RUNS=3 npm run test:live
```

On macOS the URL is in `<profile>/DevToolsActivePort`: the first line is the port and the second is the path. For example, `~/Library/Application Support/Google/Chrome/DevToolsActivePort`.

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `PLOT_LIVE_URL` | `https://plot.cash` | Deployment to test |
| `PLOT_LIVE_RUNS` | `1` | How many full lifecycles to run in a row |
| `PLOT_LIVE_AMOUNT` | `10` | PLOT per bet |
| `PLOT_LIVE_WINDOW` | `600` | Betting window in seconds |

The JSON report (`test-results/plot-live.json`) records how long each step took, and lists the bet's requests in `bet-requests.txt` (prepare, Crossmint, submit) with their latency.
