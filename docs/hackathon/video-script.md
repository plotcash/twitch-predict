# Demo video script (2 to 3 minutes)

The video the hackathon listing asks for: up to 3 minutes, public on YouTube, Loom or X, with English captions. It tells one story: a viewer who is new to crypto opens a trading stream, understands what the streamer is watching, makes a prediction with PLOT on Solana devnet and sees how it was decided.

Everything is real except the money: the market runs on the [preview](https://ovh-agents.tailfb789f.ts.net:8443/app) with live CoinGecko data, and PLOT is a devnet token with no value. Say so on screen once (shot 1).

## What has to happen live

The demo needs **ramitapai streaming a SOL chart on Twitch for about 15 minutes**, because Plot only opens automatic trading markets while the channel is live. Resolution does not need the stream: it arrives about 6 minutes after the market's window ends, whether the channel is live or not.

### Before going live (agents prepare it, nothing for Rama)

- `ramitapai` registered as a trading channel on the preview (`/operador/trading`): asset **Solana (SOL)**, templates **direction** and **movement**, automatic markets on, window **15 min**, bets open **120 s**, cadence **20 min**.
- The chat bot connected to the channel, and the overlay `/overlay/twitch/ramitapai` added to OBS as a browser source.
- A phone with Phantom on **devnet**, signed in to the preview with a wallet that already holds PLOT (buy a pack with devnet SOL the day before). A second phone or a screen recorder ready for the viewer side.

### Timeline (example: live at 15:00 UTC)

| Time (UTC) | What happens | Who records |
| --- | --- | --- |
| 15:00 | Rama goes live with a SOL chart (TradingView or similar) and the overlay ticker visible | OBS local recording (shot 1) |
| ~15:01–15:02 | Plot sees the stream live and opens a market, e.g. "Will SOL close above its 15:05 UTC price at 15:20 UTC?". The bot posts "New market: … Predict: <link>" | OBS (chat visible), phone (shot 3) |
| 15:02–15:04 | Viewer opens the link on the phone, reads the card and bets 100 PLOT; the overlay counts down "Bets close in 1:40" | Phone screen recording (shots 2, 4, 5) |
| 15:04 | Bets close. The overlay reads "Bets closed · result after 15:20 UTC" | OBS (shot 6) |
| 15:05–15:15 | Rama keeps the chart up and talks over it; type `!coin` in chat once | OBS (shot 3b) |
| ~15:15 | The stream can end here | |
| 15:20 | Window ends | |
| ~15:26–15:28 | Plot reads both prices from CoinGecko's history and resolves; the bot posts "Result: … Data: CoinGecko."; the PLOT program pays the winners on devnet | Phone (shots 7, 8), desktop (shot 9) |

If the bot or the live check lags, the first market can open a few minutes later; keep streaming until "New market" shows up in chat and bets close (about 6 minutes after it opens). If no market opens within 5 minutes of going live, check the channel on `/operador/trading` before restarting.

## Shot list

Phone shots are portrait at 360 px wide (a real phone or Chrome device mode). Captions go at the bottom third, one line each.

| # | Time | Shot | On screen | Caption / voice-over |
| --- | --- | --- | --- | --- |
| 1 | 0:00–0:12 | Twitch, ramitapai live, SOL chart full screen; the Plot ticker in the corner ("SOL $… · Down 0.50% 24h · Price data by CoinGecko") | Title card for 2 s: "Plot · trading streams for everyone". Small print: "Solana devnet · PLOT has no monetary value" | "A streamer is charting SOL. Most of the chat has no idea what they're looking at." |
| 2 | 0:12–0:32 | Phone: scan the QR or tap the link, the app opens on the channel; the "What they're watching" card | Zoom on "Easy to buy and sell", "Last hour", "Large coin: ranked #7"; tap **See details** | "Plot explains it in plain words: price, how it moved, how easy it is to trade. Data provided by CoinGecko." |
| 3 | 0:32–0:45 | Twitch chat: "New market: Will SOL close above its 15:05 UTC price at 15:20 UTC? SOL $…, −0.6% 24h. Predict: …" | Highlight the message | "Every few minutes, Plot opens a simple yes-or-no market on the price." |
| 3b | (optional, 3 s) | Chat: `!coin` → "Watching: SOL $… (…% 24h)" | | "Anyone can ask what's on screen." |
| 4 | 0:45–1:10 | Phone: the market card. Scroll through "How this market is decided": the rule, window in UTC and local time, threshold, source, and "In the last 24 h, SOL moved more than X% in 15 min in N of every 10 windows. Past data, not advice." | Zoom on the frequency line and "Price data provided by CoinGecko" | "It says exactly how it's decided, and how often a move like this happened in the last day, from CoinGecko's price history." |
| 5 | 1:10–1:30 | Phone: tap **No, same or lower**, choose 100 PLOT, confirm in Phantom (devnet), then **My bets** shows the receipt | Phantom approval sheet visible for 1 s | "The bet is a Solana transaction to the PLOT program, signed with Phantom." |
| 6 | 1:30–1:40 | Twitch: overlay ticker counting down, then "Bets closed · result after 15:20 UTC" | | "Bets close before the reference price is taken, so nobody bets knowing it." |
| 7 | 1:40–2:05 | Phone, after resolution: the resolution card. Winner and loser options, start price and end price with time and "CoinGecko", the change, "See the price chart on CoinGecko" | Point at both prices | "When the window ends, Plot reads both prices from CoinGecko's history by timestamp. Stream delay gives no edge." |
| 8 | 2:05–2:20 | Phone: scroll to "Your result": your bet 100 PLOT, total payout (includes stake), net, "Payout added to your balance" | Zoom on net result | "The viewer sees what they bet, what came back and the net, paid on-chain." |
| 9 | 2:20–2:35 | Desktop: `/api/plot/v1/markets` evidence (endpoint, timestamps, prices), then the same CoinGecko URL in a new tab returning the same points; the devnet payout transaction on Solana Explorer | | "Anyone can repeat the query and check the transaction." |
| 10 | 2:35–2:50 | End card | "Plot · plot.cash · github.com/plotcash/twitch-predict (branch coingecko) · Data provided by CoinGecko · On-chain data provided by GeckoTerminal · Built on Solana" | "Plot: trading streams anyone can follow." |

Target length: 2:50. Cut 3b and shorten 9 to stay under 3:00.

## Fallbacks

- **No market opens live:** record shots 2, 4, 7 and 8 from the preview after a market opened and resolved on the channel at another time (the result stays visible in **My bets**), and keep the live stream for shots 1, 3 and 6.
- **No stream at all:** the draft walkthrough recorded with Playwright on sample data (360 px) covers shots 2, 4, 5 (receipt), 7, 8 and the ticker. It shows sample data, so caption it "Sample data" and do not present it as a live bet.
- **Phantom on the phone fails:** sign in with Crossmint (Google or email) if the preview has it configured; otherwise bet from desktop Phantom on devnet and record the phone only for reading.

## Rules for the cut

- English captions on every shot; no music needed.
- No keys, URLs with keys, wallet secret phrases, IP addresses or email addresses on screen. The preview URL and public wallet addresses are fine.
- Do not call CoinGecko a partner or say it endorses Plot. Keep the attribution lines visible where the data appears.
- Do not fabricate: if a shot comes from sample data, the caption says so.
