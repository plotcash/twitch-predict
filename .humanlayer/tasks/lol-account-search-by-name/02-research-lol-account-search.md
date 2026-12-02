---
date: 2026-12-02
git_commit: debdee3
branch: feat/pollar-fiat-login-purchases
repository: twitch-predict
topic: Finding a streamer's LoL account without a #tag and confirming it from the live stream
type: research
tags: [lol, opgg, twitch, riot, vision, operator]
status: complete
---

# Research: finding a streamer's LoL account without a #tag

## Research Question

1. How does the LoL operator flow work today end to end (form, `/api/lol/*`, `LolMarkets`, OP.GG clients)?
2. What does OP.GG expose for finding accounts without a `#tag` (summoner search, autocomplete, MCP `lol_get_pro_player_riot_id`)?
3. What does OP.GG's live game data contain per participant, and how do champion ids map to names/images? What does the official Riot API require?
4. How can the champion a Twitch streamer is playing be determined from the live stream (Helix, previews, HLS, HUD regions, computer vision, terms)?
5. How does this repo talk to Twitch today, and which calls tell if a channel is live and playing LoL?
6. What design system does the operator page use?
7. How are the LoL module and operator UI tested?

## Research Methodology

Three parallel researchers: one codebase researcher (CodeGraph first, then Read/Grep) for questions 1, 5, 6, 7; one web/API researcher with read-only HTTP probes against OP.GG, the OP.GG MCP server, Data Dragon, Community Dragon and Riot developer docs for questions 2–3; one web researcher with live probes against Twitch (Helix docs, preview CDN, GQL/usher, ffmpeg frame grab) and literature on champion recognition for question 4. All probes ran 2026-12-02 (UTC-3). Raw responses: `/private/tmp/claude-501/-Users-ramiro--t3-projects-twitch-predict/e25ec567-128d-4cd3-931c-62b5d60e6c62/scratchpad/opgg-research/` and `.../scratchpad/stream-research/`.

## Summary

- The operator form requires a full `Name#TAG` (`parseRiotId`), checks it with the OP.GG MCP `lol_get_summoner_profile`, and stores it. There is no name-only search today.
- OP.GG's web summoner search (`lol-api-summoner.op.gg/api/v3/{region}/summoners?riot_id=`) finds accounts by **exact game name** (case- and space-insensitive, not prefix, accents not folded), paginated (10 per page, `total` in `meta`), with lookalike/impostor accounts mixed in. It returns tag, level, solo rank, `updated_at`, and a `player` object when OP.GG links the account to a pro.
- The MCP `lol_get_pro_player_riot_id` is wrong for several big names (Faker→Guti's account, Doublelift→Pobelter, Baiano→Asta, Ibai→Agresivoo), returns stale accounts for others, covers no LAN/LAS streamers and never returned `suggestions`.
- OP.GG's live-game page includes, for all 10 players, `game_name`, `tagline`, `champion_id`, `champion_name`, `champion_key`, `champion_image_url`, spells, runes and usually rank. Today the code extracts only name, tag, champion name and team.
- The official Riot API cannot search by name without a tag, and Riot's policies forbid betting/gambling and crypto.
- Twitch Helix `streams` gives `game_id` (LoL = `21779`), `title` and a preview image refreshed about every 5 minutes (1920×1080 max). The repo does not call Helix `streams` today; it reads live/title/viewers via the undocumented public GQL client.
- Live frames can be pulled from HLS in about 1 s with ffmpeg, but through undocumented GQL/usher endpoints that Twitch's Developer Agreement and ToS restrict.
- Observed live: a channel in the LoL category may be on a quiz site, spectating, or watching another streamer's stream, so "category = LoL" is weak evidence alone.
- Champion recognition from a frame has no published accuracy for the HUD portrait; Claude vision costs about 1,560–2,691 tokens per 1080p image and has no published benchmark for naming champions.
- lolpros.gg exposes an undocumented JSON API (`api.lolpros.gg/es/profiles/<slug>`) that links a Twitch login to all of a player's accounts (Riot ID, server, rank) for players it covers.

## Detailed Findings

### The operator flow only accepts a full Riot ID and confirms it with an MCP profile call

- `StreamerForm` (`src/ui/lol-operator.tsx:151-234`): Twitch channel suggestions (`/api/twitch/search`, debounce 300 ms, up to 5, shows "en vivo"); per-account Riot ID + region rows; "Verificar en OP.GG" enabled only when the Riot ID matches `/.#./`, posting to `/api/lol/lookup`; up to 5 accounts; region default `LAS`.
- Routes (`src/offchain-server.ts:319-326`) sit behind the bridge-token middleware (`:303`); the token comes from same-origin `/api/pair` (`:116`).
- `LolMarkets.lookup` (`src/lol/lol-markets.ts:323-327`) parses `{riotId, region}` and calls `profiles.profile`. `saveLink` (`:330-370`) rejects duplicates, accounts linked elsewhere, and removing the account in play; looks up only new accounts; stores OP.GG's canonical casing and a `profile` snapshot.
- `parseRiotId` (`src/lol/opgg-mcp.ts:61-65`): `/^\s*([^#]{3,16})#([^#\s]{2,5})\s*$/`. `LOL_REGIONS`: 17 regions (`:13`).
- `OpggMcpClient` (`src/lol/opgg-mcp.ts:153-238`): JSON-RPC to `mcp-api.op.gg/mcp`, 15 s timeout, one retry with a fresh session on 400/404.

```mermaid
sequenceDiagram
  participant Op as Operator (StreamerForm)
  participant API as offchain-server /api/lol
  participant LM as LolMarkets
  participant MCP as OP.GG MCP
  Op->>API: POST /lookup {riotId: "Name#TAG", region}
  API->>LM: lookup()
  LM->>MCP: lol_get_summoner_profile
  MCP-->>Op: LolProfile {riotId, level, ranks}
  Op->>API: POST /links {channel, accounts[]}
  API->>LM: saveLink() (profiles new accounts, saves lol-markets.json)
```

Testing patterns: `tests/lol-markets.test.ts` injects fakes through `deps(live, matches)` (`:58-67`, values per `gameName` or shared, `Error` values throw) and a fake `profiles.profile`; time via `T0`/`min()` or `now: () => now`; a real `Points` in `mkdtemp` for end-to-end payout tests. `tests/lol-next-game.test.ts` fakes the MCP transport (session retry, SSE). No e2e covers `/operador/lol`.

### OP.GG's web summoner search matches the exact game name and returns lookalikes next to the real account

`GET https://lol-api-summoner.op.gg/api/v3/{region}/summoners?riot_id=<q>&hl=en_US` — no headers required, `access-control-allow-origin: *`, no rate-limit headers in 15 consecutive calls, 0.4–1.2 s.

| Query (region) | Result |
|---|---|
| `Kingen` (kr) | `total: 33`, 10 per page (`&page=N`, `&per_page=30` work) |
| `Kinge` (kr) | 0 — no prefix matching |
| `kingen` / `KINGEN` / ` Kingen ` | same set — case and outer spaces ignored |
| `Hideonbush` (kr) | `Hide on bush#KR1` first — inner spaces ignored |
| `Pérez` vs `Perez` (las) | 1 vs 5 — accents not folded |
| `Hide on bush#KR1` | 5 results (`KR1`, `K R 1`, …) — tag matched ignoring spaces |
| `Kingen#` | 422 `INVALID_RIOT_ID` |

Fields per item: `puuid, game_name, tagline, level, profile_image_url, updated_at, renewable_at, revision_at, solo_tier_info{tier,division,lp}, player` (`player` non-null when OP.GG links the account to a pro: nickname, team, channels).

Ordering is not documented; pro-linked accounts came first, region-named tags often early, the rest not sorted by tier/level/date. Lookalikes observed: `Kingen#ΚR1` (Greek Kappa, level 70), `Thebausffs #EUW` (no-break space, level 1), `Thebausffs#C00L`, `Dºublelift#75918`.

OP.GG Terms (https://op.gg/policies/agreement): "personal, non-commercial use only"; prohibits "scraping or data mining" and "automated scripts to collect information". robots.txt: `User-Agent: * Allow: /`.

The typing-autocomplete endpoint of op.gg's search box was not found in the downloaded bundles.

### The MCP pro-player lookup is unreliable and does not cover LATAM streamers

Response: `{"data":{"player":{nickname, real_name, region, team, riot_id{game_name,tagline,full}, aliases}},"suggestions":[]}`; not found → JSON-RPC error `-32700 "Pro player not found for the provided alias."`.

| Query | Returned | Assessment |
|---|---|---|
| Faker/KR | Guti, `Faker#구라티` | wrong |
| Doublelift/NA | Pobelter | wrong |
| Baiano/BR | Asta | wrong |
| Ibai/EUW | Agresivoo | wrong |
| Caedrel/EUW, Tyler1/NA | `Tunahan Kuzu#EUW`, `DaRkHaWk72#NA1` | stale accounts |
| Kingen/KR, Jankos, Agurin, Ruler, Chovy, Caps… | own nickname | likely correct |
| Thebausffs, LAN/LAS streamers (Plugo, Grell, Leza…) | not found | not covered |

None of the other 27 MCP tools searches by name without a tag or by streamer; there is no live-game tool.

### OP.GG's live game lists every player's champion, and the code reads only part of it

Live page fields (`initialResult.data`): `game_id`, `created_at`, `game_map`, `game_type{game_type}`, `teamsData{blueTeam, redTeam}` with `banned_champions` and `participants[]`: `puuid, game_name, tagline, level, champion_id (e.g. 897), champion_name ("K'Sante"), champion_key, champion_image_url, spells, rune_build, league_stats, team_key`. Hidden players have `puuid:null, game_name:"", tagline:""` but keep champion data. Pages 90–560 KB, 0.7–2.1 s.

Code today (`src/lol/opgg-live.ts:45-65`): `LiveParticipant = {gameName, tagLine, champion, team}`; throws "La partida en vivo no incluye a …" if the player is not among participants.

Champion assets: Data Dragon `16.23.1`, `champion.json` with 173 champions (`key` = numeric id); square icon `/cdn/<v>/img/champion/<Id>.png` 128×128; loading art 308×560; Community Dragon icons by numeric id (`.../champion-icons/897.png`).

### The official Riot API needs the tag and forbids betting

account-v1 has only `by-riot-id/{gameName}/{tagLine}`, `by-puuid`, `me`; no search. spectator-v5 `active-games/by-summoner/{puuid}` returns `championId` per participant. Keys: development (24 h, not for public products), personal (not for public consumption), production (needs a prototype). Policies (https://developer.riotgames.com/policies/general): "Your product cannot feature betting or gambling functionality." and "No cryptocurrencies, no blockchain".

### Twitch exposes the category and a 5-minute preview officially; live frames need undocumented endpoints

- Helix `GET /helix/streams?user_login=` (app token): `game_id`, `game_name`, `title`, `thumbnail_url` ("a frame from the last 5 minutes"), `started_at`; up to 100 logins per call. LoL `game_id = 21779`.
- Preview CDN `static-cdn.jtvnw.net/previews-ttv/live_user_<login>-1920x1080.jpg`: real 1080p JPEG (188–356 KB), `cache-control: max-age=300`, no `Last-Modified`, query strings do not bust the cache; offline → 302 to a 404 image. Larger sizes are padded, not real.
- HLS: GQL `streamPlaybackAccessToken` (public client id, no OAuth) + usher m3u8 → 1080p60 source; `ffmpeg -frames:v 1` returned a frame in ~1.0 s. Server-side ads can be captured during breaks.
- Developer Agreement (https://legal.twitch.com/legal/developer-agreement/): only documented Program Materials (§XI); no storing Twitch Content beyond 24 h caching (Sched. 1 §C); embedded player required to display video (§D). ToS §7 forbids data mining/robots and downloading; prohibited conduct xi forbids automated access.

Observed live on 2026-12-02: `thebausffs` in the LoL category showing a browser quiz; `agurin` first spectating (no own-champion HUD; both teams' panels with names), then watching another streamer's Twitch stream with that streamer's HUD inside the frame.

### This repo reads Twitch through the public GQL client; no call returns the category or a thumbnail

- `src/prediction.ts:12-13`: public web client id `kimne78kx3ncx6brgo4mv6wki5h1ko`, predictions query.
- `src/twitch-search.ts:4-24`: GQL `searchUsers(first:10){… stream{id}}` → `{login, displayName, live}`, 8 s timeout, 15 s cache; route `/api/twitch/search` (`src/offchain-server.ts:158-162`).
- `src/twitch-source.ts:5,28,52`: GQL `user{stream{title viewersCount}}` → `{live, title, viewers}`.
- Helix is used for auth (`twitch-auth.ts:56`), the cloud bot (`cloud/twitch-bot.ts:250-257`, app token via `client_credentials`) and cloud predictions (`cloud/plot/twitch-adapter.ts`). No `helix/streams`, `game`, `boxArt` or thumbnail usage exists.
- Env var names: `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `AUTH_ORIGIN`, `PLOT_TWITCH_USER_TOKEN`, `PLOT_TWITCH_EVENTSUB_*`, `LOL_MARKETS`, `LOL_POLL_MS`, `DATA_DIR`.

### Where the own champion appears on screen, and how it can be recognized

| Place | Shows | Notes |
|---|---|---|
| Bottom-center HUD | own champion portrait (~70 px at 1080p, varies with HUD scale 20–100) | webcams often sit right next to it |
| Chat/event log | `Name (Champion)` text | readable text, mid-left |
| Tab scoreboard | 10 portraits + names | only while Tab is held |
| Spectator mode | both teams' panels with names | no own-champion HUD |
| Loading screen / champ select | splash/icons with names | short phases |

Recognition approaches: template matching (OpenCV `TM_CCOEFF_NORMED`, used on minimap icons, e.g. Maknee/LeagueMinimapDetectionOpenCV), YOLO/CNN (LeagueAI, pyLoL; minimap detection 0.588 mAP in one AAAI abstract), OCR (Tesseract) of rendered names, vision LLMs. Claude vision: JPEG/PNG/WebP, `⌈w/28⌉×⌈h/28⌉` tokens; 1920×1080 → 1,560 tokens (standard tier, resized to 1456×819) or 2,691 (high-res tier); limitations include small images under 200 px. No published accuracy exists for HUD-portrait matching or for LLMs naming champions.

### Non-visual sources link Twitch channels to accounts for some players

| Source | Data | Access |
|---|---|---|
| lolpros.gg `api.lolpros.gg/es/profiles/<slug>` | `social_media.twitch` + all accounts (Riot ID, server, rank, peak) | undocumented JSON, 200 without a key |
| DeepLOL `/strm/<name>` | accounts + Twitch links (streamers with 200+ h registered) | no public API |
| OP.GG `/lol/spectate/live/pro-gamer` | pros in game now with champion | no API, pros only |
| Twitch panels (GQL `user.panels`) | bios; Agurin had ranks but no op.gg link | undocumented GQL |
| Chat bots (Nightbot `$(leagueoflegends Name#Tag region)`) | Riot ID inside the command config, output in chat | needs chat access |

### Operator page design system

Tokens (`public/lol-operator.css:2`): bg `#080808`, surface `#141210`, surface-2 `#1f1b18`, line `#2a2522`, text `#f4f0ed`, muted `#b1aaa5`, accent `#ff9c78`, live `#7fd7a6`, warn `#ffcf70`, error `#ff8f9f`; dark only. Type: `14px/1.5 Inter`, tabular numbers; h1 22/600, h2 17/600 (Fraunces from `points-ui.css`); detail 13 px; chips 12 px; inputs 16 px. Spacing: 16 px gutters + safe areas, 112 px bottom reserve for the fixed bottom bar (48 px primary button). Radii: card 20, rows 12–14, pills 999. Touch targets ≥ 44 px. `.lol-suggestions`: bordered list, 14 px radius, full-width 44 px rows. Components: `Button` (CVA variants, `aria-busy` loading), `Input` (`.plot-input`, 44 px). AGENTS.md: design at 360 px (check 320), one primary action in the thumb zone, 44×44 targets, safe areas, keyboard must not cover fields, no color-only states, respect reduced motion.

## Code References

- `src/ui/lol-operator.tsx:151-234` — StreamerForm, Riot ID rows, lookup button
- `src/ui/lol-operator.tsx:19-34` — bridge-token `api()` helper
- `src/offchain-server.ts:116,303,319-326,350,364` — pair, auth middleware, LoL routes, page, poll timer
- `src/lol/lol-markets.ts:323-370` — `lookup`, `saveLink`
- `src/lol/opgg-mcp.ts:13,61-65,153-238` — regions, `parseRiotId`, MCP client
- `src/lol/opgg-live.ts:26-84` — live game fetch and `parseLiveGamePayload`
- `src/twitch-search.ts:4-24`, `src/twitch-source.ts:5-52`, `src/prediction.ts:12-13` — Twitch GQL usage
- `public/lol-operator.css` — operator tokens and layout
- `tests/lol-markets.test.ts:58-67` — `deps()` fake helper

## Architecture Documentation

- The LoL module is dependency-injected: `LolDeps {live, history, profiles?, publish, now?, deadlineMs?}`; OP.GG clients are thin adapters with Spanish error messages; unknown live status is never treated as "not in game".
- Operator endpoints are local-only (bridge token from a same-origin pairing route), serial per channel, persisted to `lol-markets.json` atomically.
- Twitch reads go through the public GQL web client; Helix app tokens exist only in the cloud bot.

## Open Questions

- Which endpoint powers op.gg's typing autocomplete; sustained rate limits on `lol-api-summoner.op.gg`; stability of result ordering.
- Whether the Developer Agreement's 24 h cache rule covers a single extracted preview frame.
- Accuracy of vision LLMs or template matching on the HUD portrait at varied HUD scales and with overlays.
- Coverage of lolpros.gg for LATAM (LAS/LAN) streamers and its terms of use.
- How to distinguish "playing" from "spectating / watching another stream" in a frame.
