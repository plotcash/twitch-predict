---
task: lol-account-search-by-name
type: plan
repo: twitch-predict
branch: feat/pollar-fiat-login-purchases
sha: debdee3
based_on: 03-design-discussion-lol-account-search.md
---

# Plan: link a streamer's LoL account without the #tag

Precedence: design discussion > research > ticket. Everything runs in the points POC server (`src/offchain-server.ts`), behind the existing bridge-token `/api` middleware.

## Overview

```mermaid
flowchart LR
  P1[Phase 1\nSearch + lookalikes] --> P2[Phase 2\nLive verification]
  P2 --> P3[Phase 3\nChampion hint\ngemini-decision-1]
  P2 --> P4[Phase 4\nOperator UI 360/320 px]
  P3 --> P4
  P4 --> P5[Phase 5\nEnd-to-end check + docs]
```

Each phase ends green on `npm run typecheck`, `npm run lint`, `npm test`, and is committed separately.

## Scope decision carried into the plan (Q6)

"Block linking until verified live" applies to **every account newly added to a channel**, whether found by search or typed as `Name#TAG`. Accounts already linked before this change keep working (treated as legacy, shown as "sin verificar"). If this is too strict for second/third accounts, the change is one check in `saveLink`.

---

## Phase 1 — Candidate search and lookalike detection

**Goal:** operator types the on-screen name + region and gets candidates; no linking changes yet.

New files:
- `src/lol/opgg-search.ts`
  - `OpggSummonerSearch.accounts(name, region, page = 1): Promise<LolCandidate[]>` → `GET https://lol-api-summoner.op.gg/api/v3/{region}/summoners?riot_id=<name>&hl=en_US&page=<n>`; 10 s timeout; own user agent; 5-minute in-memory cache keyed by `region:name:page`.
  - `toCandidates(json)` → `LolCandidate { riotId, region, level, rank?: string, updatedAt?: string, proNickname?: string, source: 'opgg' | 'lolpros', lookalike?: string }` (rank formatted like `toProfile`).
  - Errors in Spanish, same style as `opgg-mcp.ts` ("OP.GG no respondió la búsqueda.", 422 → "Ese nombre no es válido.").
- `src/lol/lolpros.ts`
  - `Lolpros.accountsForTwitch(login): Promise<LolCandidate[]>` → `api.lolpros.gg/es/profiles/<slug>`; resolve the slug from the Twitch login (search endpoint to confirm during implementation; if only slug lookups exist, try the login as slug). Returns `[]` on 404; never throws to the caller except as a soft `error` string.
- `src/lol/lookalike.ts`
  - `lookalikeReason(gameName, tagLine): string | undefined`: mixed scripts (Greek/Cyrillic letters in Latin text), no-break / zero-width spaces, NFKC differences, leading/trailing spaces. Messages like "El tag usa una letra griega (Κ) en lugar de K".
- `LolMarkets.search({ channel, name, region, page })` in `src/lol/lol-markets.ts`: merges lolpros (first, only on page 1) + OP.GG, de-duplicates by `accountKey`, sorts lookalikes last, marks accounts already linked to another channel.
- `LolDeps` gains `search?` and `lolpros?`.
- Route: `POST /api/lol/search` in `src/offchain-server.ts`.

Tests (`tests/lol-search.test.ts`, fixtures saved from the research probes):
- `tests/fixtures/opgg-search-kingen.json` (Kingen KR, includes `Kingen#ΚR1`), `opgg-search-thebausffs.json` (no-break space), `lolpros-agurin.json`.
- Parsing, pagination fields, lookalike reasons (Greek Kappa, NBSP, `C00L` is **not** flagged — digits are legitimate), merge order, de-dup, "ya vinculada a @x".

Success: `/api/lol/search {name:"Kingen", region:"KR"}` returns `Kingen#KR1` without warning and `Kingen#ΚR1` last with a warning (manual check against the live API).

## Phase 2 — Live verification (no AI yet)

**Goal:** for a candidate, know whether the channel is live in LoL and whether that account is in a game now, with which champion; issue a verification token; `saveLink` requires it.

Changes:
- `src/lol/opgg-live.ts`: `LiveParticipant` adds `championId?: number`, `championImageUrl?: string` (already in the payload). Extend the existing fixture test.
- New `src/twitch-stream.ts`: `TwitchStream.info(login)` via the public GQL client (same client id and style as `src/twitch-search.ts`): `user(login){ stream{ id title game{ id name } previewImageURL(width:1920,height:1080) } }` → `{ live, gameId, gameName, title, previewImageUrl }`. 8 s timeout, 30 s cache.
- `LolMarkets.verify({ channel, riotId, region })`:
  1. `stream.info(channel)` → must be live and `gameId === '21779'` (League of Legends).
  2. `live.status(candidate)` → must be in a game; take `champion`, `championImageUrl`, `game.id`, `startedAt`.
  3. Returns `{ stream: {live, gameName, title, previewImageUrl}, game?: {champion, championImageUrl, gameId, startedAt, gameType}, verified, reason, token? }`.
  4. `token` = HMAC (key derived from the existing bridge token file) over `channel|accountKey|gameId|champion|expiresAt`, valid 15 min.
- `saveLink`: each account not already in the channel must carry a valid `verification` token for that channel and account; stores `verifiedAt`, `verifiedGameId`, `verifiedChampion` on the `LolAccount`. Existing accounts are untouched (legacy).
- Route: `POST /api/lol/verify`.

Tests (`tests/lol-verify.test.ts`):
- Not live / other category / spectating-not-in-game → `verified:false` with Spanish reasons.
- In game → token; `saveLink` accepts it, rejects missing, expired, tampered, or another account's token.
- Legacy links load and keep working.

Success: with a live LoL streamer, verify returns their champion and a token; saving without a token fails with "Verificá la cuenta en vivo antes de vincularla."

## Phase 3 — Champion hint with `gemini-decision-1`

**Goal:** add a hint, never a gate.

- New `src/lol/champion-vision.ts`:
  - `ChampionVision.check(previewJpeg, champions: string[]): Promise<{ ownGame?: {value, probability}, champion?: {value, probability}, error?: string }>`.
  - Request (design Q8): `POST https://opencode.ai/inference/go/systemone/v1/systemone`, `Authorization: Bearer $OPENCODE_API_KEY`, model `LOL_VISION_MODEL ?? 'gemini-decision-1'`, `state` = text + `image_url` data URL, questions `own_game` (`noul`) and `champion` (`choice`, criteria = candidate champions + `none`). 20 s timeout.
  - Disabled (returns `{ error: 'sin clave' }`) when `OPENCODE_API_KEY` is unset.
- `verify` downloads the preview (max ~400 KB, JPEG), calls `vision.check` with the in-game champions of **all** candidates the operator is comparing (1–3), and adds `hint: { match: boolean, champion, probability, ownGame }` to the response. Image is not stored.
- Threshold `LOL_VISION_MIN_PROBABILITY` (default set from the labeled set below).
- Labeled set: `scripts/lol-vision-eval.ts` captures ~20 previews from live LoL channels (own game, spectating, menus, other streams) into the scratchpad with the OP.GG champion as the label, runs the vision call, prints accuracy and a probability histogram. Images are not committed (Twitch storage terms); only the summary goes into the PR.
- Needs the user's Go key → requested with the secure secret form when this phase starts.

Tests (`tests/lol-vision.test.ts`): request body shape (questions, criteria limited to given champions + `none`, headers), parsing, timeout/HTTP errors → `error`, no key → disabled, hint rule (`own_game` false or low probability → no match).

Success: eval prints accuracy per case type; hint shows on a live streamer.

## Phase 4 — Operator UI (mobile first)

Changes in `src/ui/lol-operator.tsx` and `public/lol-operator.css` (tokens unchanged):
- `StreamerForm` step "Buscar cuenta": name field (16 px, 44 px tall) + region select + "Buscar" (secondary). The typed-`Name#TAG` path stays, now also requiring verification.
- Candidate list (`.lol-candidates`): one 44 px+ row per account with Riot ID, region, rank, level, "activa hace N días", source chip ("lolpros" / "OP.GG"), pro nickname if any; lookalikes last with a warning icon + text; "Ver más" for the next page.
- "Comprobar en vivo" card for the selected candidate(s): stream preview image (16:9, full width, `loading="lazy"`, alt text), stream title and category, per candidate "En partida con <champion icon + name>" or "No está en partida"; hint line ("La IA ve a Ahri en el stream · 91 %" / "Sin pista"); never color-only.
- Primary action in the bottom bar: "Vincular <Riot ID>" enabled only with a valid token; otherwise the bar explains why ("Esperá a que @canal esté en partida").
- Card in the list shows "Verificada el <fecha> con <campeón>" per account, or "sin verificar" for legacy accounts.
- Bump `?v=` on `public/lol-operator.html`.

Checks: Playwright screenshots at 360 and 320 px (no horizontal overflow, no JS errors), keyboard not covering the name field, reduced motion.

## Phase 5 — End-to-end check and docs

- Manual run against a live LoL streamer: search → verify → hint → link → round opens on that account.
- Module headers document the terms risk accepted in Q7 (OP.GG search, lolpros, Twitch GQL/preview) and Go decision usage.
- `.env.example`: `OPENCODE_API_KEY=`, `LOL_VISION_MODEL=gemini-decision-1`, `LOL_VISION_MIN_PROBABILITY=`.
- Update `02-research` open questions with what was learned (lolpros slug lookup, real accuracy).

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| OP.GG / lolpros / Twitch GQL change or block | Calls only on operator action, caches, clear Spanish errors; typed `Name#TAG` still works |
| Vision hint wrong | Hint only; operator decides; `own_game` filter; threshold from eval |
| Strict Q6 blocks adding offline alt accounts | One check in `saveLink` to relax later |
| Preview up to 5 min old | Show its age ("captura de hace ~N min"); operator can retry |
| Go decision cap ($10/month) | <$0.001 per check; on-demand only |

## Out of scope

Moving to the cloud worker / PLOT markets; self-service linking; storing stream images; automatic linking.

## Implementation notes (2026-12-02)

- Implemented in: `src/lol/lookalike.ts`, `src/lol/opgg-search.ts`, `src/lol/lolpros.ts`, `src/twitch-stream.ts`, `src/lol/champion-vision.ts`, `LolMarkets.search/verify` and the token check in `saveLink` (`src/lol/lol-markets.ts`), routes `POST /api/lol/search` and `POST /api/lol/verify`, operator CSP for OP.GG champion icons, the new form in `src/ui/lol-operator.tsx`, `scripts/lol-vision-eval.ts`. Tests: `tests/lol-search.test.ts`.
- lolpros: `GET /es/search?query=<login>` returns profiles without social links; the full profile (`/es/profiles/<slug>`) has `social_media.twitch`, used to confirm the channel. It answers **429 with "contact us for an API key"** after a burst of requests (our eval run); the search then continues with OP.GG only and shows a notice.
- Real `gemini-decision-1` answer shape: `answers.own_game = {type:'noul', noul:<P(yes)>, confidence}` and `answers.champion = {type:'choice', choice:'c0', probabilities:{…}, confidence}`. 1,351 input tokens per 1280×720 preview, list cost $0.000135, ~1.2–2.7 s.
- Eval on live streams (10 channels with lolpros accounts): 1 in-game case, correct (Volibear, p=0.64 and 0.76 in two runs); 9/9 channels without an own game answered `none`. Too few positives to tune the threshold; default stays 0.6. Re-run `scripts/lol-vision-eval.ts` when more covered streamers are in game.
- Previews come as data URLs (1280×720, ~150–230 KB) so the operator sees the exact frame the AI saw; their CDN age is shown ("captura de hace ~N min").
- The end-to-end flow ran against real services: search 1.3–1.8 s, verify 1.8–2.3 s, `Thebausffs#COOL` verified in game with Volibear and linked; no overflow at 360/320 px, no JS errors.
