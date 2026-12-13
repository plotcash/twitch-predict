# Demo video script (2 to 3 minutes)

> **Status: plan and shot list. There is no delivery video yet.** The only footage so far is a ~30 s Playwright walkthrough on sample data (`renders/TWIT-43/walkthrough-draft-360.webm` in the captain drive, not committed, not public). It exists to fix the framing and the captions, not to be submitted: it shows fixture prices, a simulated wallet and a simulated payout, and it cannot prove a signed bet or a devnet payment. What is still missing is listed at the end of this file.

The video the hackathon listing asks for: up to 3 minutes, public on YouTube, Loom or X, with English captions. One story: a viewer who is new to crypto opens a trading stream, understands what the streamer is watching, makes a prediction with PLOT on Solana devnet and sees how it was decided.

Everything is real except the money: the market runs on the [preview](https://ovh-agents.tailfb789f.ts.net:8443/app?channel=ramitapai#markets) with live CoinGecko data, and PLOT is a devnet token with no value. Say so on screen once (shot 1).

## What has to happen live

The demo needs **ramitapai streaming a SOL chart on Twitch for about 15 minutes**, because Plot only opens automatic trading markets while the channel is live.

Two separate waits, and neither is a promise about the bet:

- **Bets close before the reference price is taken** (`betSeconds` after the market opens), and that is when the bet has to be signed and confirmed. The target for the demo is **120 s**; the channel stored on the preview today still has **180 s**, so a take before that setting changes has about 3 minutes to sign.
- **Resolution waits for published data, not for the stream.** After the market's window ends, Plot keeps reading CoinGecko's history until both points exist. For a coin that is normally a few minutes after the window ends (the price series lags the market); the resolver stops trying 30 minutes after the window and cancels the market with a refund if a point never arrives.

So the stream only has to stay up until the bet is in, and the recording continues on the phone once the market resolves.

## What has to be ready before recording

The channel exists on the preview with SOL and a 15-minute window. Everything else below needs a write that these docs cannot do: the operator password for the channel settings, Twitch credentials for the bot, and a wallet on the recording phone. Each item says what is true today.

- `ramitapai` registered as a trading channel (already done: SOL, window 15 min) **and configured for the demo**: `autoOpen` on, bets open **120 s** (today: off and **180 s**; both are pending changes, not the current state), cadence **20 min**.
- The chat bot connected to the channel, and the overlay `/overlay/twitch/ramitapai` added to OBS as a browser source.
- A phone with Phantom on **devnet**, signed in to the preview at **`/app?channel=ramitapai#markets`** with a wallet that already holds PLOT (a pack bought with devnet SOL beforehand). The channel in the link is what mounts the card and the markets.
- The operator signed in to `/operador/trading` to watch the channel's state during the take.

## Timeline (example: live at 15:00 UTC)

| Time (UTC) | What happens | Who records |
| --- | --- | --- |
| 15:00 | Rama goes live with a SOL chart (TradingView or similar) and the overlay ticker visible | OBS local recording (shot 1) |
| ~15:01–15:02 | Plot sees the stream live and opens a market, e.g. "Will SOL close above its 15:05 UTC price at 15:20 UTC?". The bot posts "New market: … Predict: <link>" | OBS (chat visible), phone (shot 3) |
| 15:02–15:04 | Viewer opens the link on the phone, reads the card and bets 100 PLOT; the overlay counts down the time left before bets close | Phone screen recording (shots 2, 4, 5) |
| ~15:04–15:06 | Bets close two minutes after the market opened (120 s, the demo target; the 180 s stored on the preview today makes it three). The overlay reads "Bets closed · result after 15:20 UTC" | OBS (shot 6) |
| 15:06–15:15 | Rama keeps the chart up and talks over it; type `!coin` in chat once | OBS (shot 3b) |
| ~15:15 | The stream can end here | |
| 15:20 | Window ends | |
| from ~15:26 | Plot reads both prices from CoinGecko's history and resolves; the bot posts "Result: … Data: CoinGecko."; the workers settle and pay on devnet. If a point is still missing, keep the phone rolling and check again: the market cancels with a refund 30 minutes after the window | Phone (shots 7, 8), desktop (shot 9) |

If the bot or the live check lags, the first market can open a few minutes later; keep streaming until "New market" shows up in chat. If no market opens within 5 minutes of going live, check the channel on `/operador/trading` before restarting.

## Shot list

Phone shots are portrait at 360 px wide (a real phone or Chrome device mode). Captions go at the bottom third, one line each.

| # | Time | Shot | On screen | Caption / voice-over |
| --- | --- | --- | --- | --- |
| 1 | 0:00–0:12 | Twitch, ramitapai live, SOL chart full screen; the Plot ticker in the corner ("SOL $… · Down 0.50% 24h · Price data by CoinGecko") | Title card for 2 s: "Plot · trading streams for everyone". Small print: "Solana devnet · PLOT has no monetary value" | "A streamer is charting SOL. Most of the chat has no idea what they're looking at." |
| 2 | 0:12–0:32 | Phone: open `/app?channel=ramitapai#markets`, sign in with Phantom on devnet, the "What they're watching" card appears | Zoom on "Easy to buy and sell", "Last hour", "Large coin: ranked #7"; tap **See details** | "Plot explains it in plain words: price, how it moved, how easy it is to trade. Data provided by CoinGecko." |
| 3 | 0:32–0:45 | Twitch chat: "New market: Will SOL close above its 15:05 UTC price at 15:20 UTC? SOL $…, −0.6% 24h via CoinGecko. Predict: …" | Highlight the message | "Every few minutes, Plot opens a simple yes-or-no market on the price." |
| 3b | (optional, 3 s) | Chat: `!coin` → "Watching: SOL $… (…% 24h) via CoinGecko" | | "Anyone can ask what's on screen." |
| 4 | 0:45–1:10 | Phone: the market card. Scroll through "How this market is decided": the rule, window in UTC and local time, threshold, source, and the asset's history line ("In the last 24 h, SOL moved more than 0.25% in 15 min in N of every 10 windows. Past data, not advice." — the shot shows whatever the day gives, so read the numbers on screen) | Zoom on the history line and "Price data provided by CoinGecko" | "It says exactly how it's decided, for its own length of window. That other line is how often SOL moved at all in 15 minutes over the last day, up or down: context from CoinGecko's price history, not a prediction." |
| 5 | 1:10–1:30 | Phone: tap **No, same or lower**, choose 100 PLOT, confirm in Phantom (devnet), then **My bets** shows the receipt | Phantom approval sheet visible for 1 s | "The bet is a Solana transaction to the PLOT program, signed with Phantom." |
| 6 | 1:30–1:40 | Twitch: overlay ticker counting down, then "Bets closed · result after 15:20 UTC" | | "Bets close before the reference price is taken, so nobody bets knowing it." |
| 7 | 1:40–2:05 | Phone, after resolution: the resolution card. Winner and loser options, start price and end price with time and "CoinGecko", the change, "See the price chart on CoinGecko" | Point at both prices | "When the window ends, Plot reads both prices from CoinGecko's history by timestamp. Stream delay gives no edge." |
| 8 | 2:05–2:20 | Phone: scroll to "Your result" and show what actually happened: the bet, the total payout (which includes the stake), the net, and the state of the payment. If the market was canceled, show the refund instead | Zoom on the net and on the payment state | "The viewer sees what they bet, what came back and the net, settled on-chain." Do not claim a win: record this after the result is known |
| 9 | 2:20–2:35 | Desktop: the public receipt of **the same market** as shots 4, 5, 7 and 8, from `/api/plot/v1/markets` → `trading.evidence`: the endpoint, its parameters, the plan that answered, the two points with timestamps, and `request.url` (no key). Then, if the payout exists, the devnet transaction on Solana Explorer | Do not open an authenticated endpoint in a browser tab | "The receipt keeps the endpoint, the parameters and the two prices, with no key in it. Anyone can send that query with their own CoinGecko key and read the same points." |
| 10 | 2:35–2:50 | End card | "Plot · plot.cash · github.com/plotcash/twitch-predict (branch coingecko) · Data provided by CoinGecko · On-chain data provided by GeckoTerminal · Built on Solana" | "Plot: trading streams anyone can follow." |

Target length: 2:50. Cut 3b and shorten 9 to stay under 3:00.

## Fallbacks

- **No market opens live:** record shots 2, 4, 7, 8 and 9 from the preview after an automatic market opened and resolved on the channel at another time (the result stays visible in **My bets**), and keep the live stream for shots 1, 3 and 6. The bet, the result and the receipt have to come from **one and the same market**: a payment screenshot from another market proves that something paid, not how this one was decided.
- **No stream at all:** no fallback is acceptable for the submission. The Playwright draft on sample data covers shots 2, 4, 7, 8 and the ticker, but it shows fixture data and a simulated payout, so it can only be used as a reference for the cut.
- **Phantom on the phone fails:** sign in with Crossmint (Google or email) if the preview has it configured; otherwise bet from desktop Phantom on devnet and record the phone only for reading.

## Rules for the cut

- English captions on every shot; no music needed.
- No keys, URLs with keys, wallet secret phrases, IP addresses or email addresses on screen. The preview URL and public wallet addresses are fine.
- Do not call CoinGecko a partner or say it endorses Plot. Keep the attribution lines visible where the data appears.
- Do not fabricate: if a shot comes from sample data, the caption says so, and nothing that did not happen on devnet is presented as paid.

## Still missing before this can be recorded

1. `autoOpen` on for `ramitapai` (today it is off) and bets open at 120 s (today 180 s). Both are pending changes that need the operator password on `/operador/trading`; until then a take works, it just gives 3 minutes to sign.
2. The chat bot connected to the channel and the overlay in OBS.
3. A devnet wallet with PLOT on the recording phone.
4. A live take with the stream up until the bet is signed, then the wait for the resolution.
5. The public upload and the link, which go into the Earn listing together with Rama's X handles.

## What a manual receipt can and cannot show

There is a helper on the preview host that creates a market by hand, funds two viewers with devnet SOL, makes them bet on opposite sides and settles it, fixing the winner as the streamer's own decision. It is a good way to show **a real devnet payment** for the generic part of the story, but its market has no CoinGecko evidence: it was not decided by prices, so a shot of it can never stand in for shots 7 and 9. If it is used at all, label it as a payment demo, separately from the automatic market's resolution.
