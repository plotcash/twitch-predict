---
task: lol-account-search-by-name
type: design-discussion
repo: twitch-predict
branch: feat/pollar-fiat-login-purchases
sha: debdee3
---

# Design Discussion: link a streamer's LoL account without knowing the #tag

## Summary of change request

Today the operator must type the exact `Name#TAG` of each Riot account. For streamers we do not know, we only see the name on screen (no tag). We want to find the account from the name, and confirm it is really theirs by checking the live game against what the stream shows (which champion they are playing). Plan first, then implement.

## Current State

- The operator picks a Twitch channel from suggestions, then types each Riot ID as `Name#TAG` plus region, presses "Verificar en OP.GG", and sees level and rank if it exists.
- Without the tag there is no way forward: the form does not search, and nothing tells the operator whether an account belongs to that streamer.
- The live game check exists only for running markets (who is in game, which queue); it is not used while linking.
- Nothing looks at the Twitch stream itself (category, title or image).

## Desired End State

- The operator types the name seen on screen (or the streamer's handle) and a region, and gets a list of candidate accounts with tag, rank, level, last activity and warnings for lookalikes.
- While the streamer is live and in a game, the panel shows, for each candidate, whether it is in a game right now and with which champion, next to a recent image of the stream, so the match is obvious.
- Optionally, the system reads the champion from the stream image and marks the candidate that matches.
- The operator confirms; the chosen account is linked exactly like today (stored with its tag).
- Works at 360 px (and 320 px), one primary action in the thumb zone, 44 px targets, no color-only states.

## What we're not doing

- Moving the LoL POC to the cloud worker / PLOT markets (separate decision).
- Self-service linking by streamers or viewers; Riot sign-on (RSO).
- Recording, storing or re-broadcasting Twitch video.
- Automatic linking without operator confirmation (unless chosen in Q4).
- Using the official Riot API (needs a production key; policies forbid betting).

## Proposed End State Architecture

```mermaid
flowchart LR
  subgraph Operator panel (/operador/lol)
    F[Name seen on screen + region\n(Twitch channel already chosen)] --> L[Candidate list\nlookalikes last, with warning]
    L --> V[Live check card:\nstream preview + in-game candidates + champion + AI hint]
    V -->|only when verified| C[Operator confirms account]
  end
  F -->|POST /api/lol/search| S[LolAccountSearch]
  S --> OS[OP.GG summoner search\nlol-api-summoner.op.gg, exact name, paginated]
  S --> LP[lolpros.gg by Twitch login]
  V -->|POST /api/lol/verify| VR[LolLiveVerify]
  VR --> LG[OpggLiveGame.status per candidate\nchampion id/name/icon, game id, start]
  VR --> TW[Twitch public GQL:\nlive, category, title, previewImageURL]
  VR --> CV[OpenCode Go gemini-decision-1 on the preview:\nchoice = in-game champions + none]
  C -->|POST /api/lol/links + verification token| LM[LolMarkets.saveLink]
```

Key pieces (all inside the current points POC server, `src/offchain-server.ts`):

- `src/lol/opgg-search.ts`: `searchAccounts(name, region, page)` → `LolCandidate {riotId, region, level, rank, updatedAt, proNickname?, lookalike?: string, source: 'opgg'|'lolpros'}`. Low volume: called only on operator search, cached ~5 min.
- `src/lol/lolpros.ts`: `accountsForTwitch(login)` → candidates tagged `source: 'lolpros'`, merged and de-duplicated with OP.GG results (lolpros first).
- `src/lol/lookalike.ts`: flags confusables (non-Latin letters mixed into Latin names/tags, no-break/zero-width spaces, NFKC changes) with a readable reason; flagged candidates sort last and show the warning in text.
- `src/lol/opgg-live.ts`: `LiveParticipant` gains `championId` and `championImageUrl` (already in the payload).
- `src/twitch-stream.ts`: `streamInfo(login)` via the public GQL client (like `src/twitch-search.ts`) → `{live, gameId, gameName, title, previewImageUrl}`.
- `src/lol/champion-vision.ts`: given the preview JPEG and the champions of in-game candidates, calls OpenCode Go's **`gemini-decision-1`** (System One endpoint `https://opencode.ai/inference/go/systemone/v1/systemone`, key in `OPENCODE_API_KEY`, model overridable with `LOL_VISION_MODEL`) with one `choice` question whose criteria are those champions plus `none`; returns value + probability as a hint only. No image is stored (Q8).
- `LolMarkets.verify({channel, riotId, region})` → `{stream, live, hint, verified, reason, token?}`. `verified` requires: channel live, category League of Legends, candidate in a game right now. `token` is short-lived and signed (account + game id + champion + time).
- `saveLink` requires a valid, unexpired token for every **new** account (Q6). Stored per account: `verifiedAt`, `verifiedGameId`, `verifiedChampion`, `hint`.
- UI (`src/ui/lol-operator.tsx`): inside `StreamerForm`, a search step (name + region) → candidate list → "Comprobar en vivo" card → "Vincular" enabled only when verified. The operator always decides (Q4).

## Design Questions

All design questions are resolved (see below).

## Resolved Design Questions

### Q7. Terms risk → **A. Accept for the POC with low volume**
Rationale: the only way to search without a tag today. Pattern: on-demand calls only (operator search/verify), 5-minute caches, no video or images stored, risk documented in module headers.
Discarded: B (documented sources only) does not solve name-only search.

### Q1. Confirming from the stream → **B. Operator compares, plus an AI hint from the preview image**
Rationale: the constrained question ("which of these 1–3 champions is on screen?") is far easier than open recognition, and the operator still decides.
Update (user, 2026-12-02): **do not use Claude vision; use a model from the OpenCode Go plan** — resolved in Q8 (`gemini-decision-1`, a `choice` question limited to the in-game champions plus `none`).

### Q2. Candidate sources → **B. OP.GG summoner search + lolpros.gg by Twitch login**
Rationale: OP.GG covers everyone by exact name; lolpros finds the real accounts when the on-screen name differs.
```ts
const candidates = dedupe([...await lolpros.accountsForTwitch(channel), ...await opgg.searchAccounts(name, region)]);
```
Discarded: A (misses differently named accounts), C (MCP pro lookup proved unreliable).

### Q3. Stream data → **B. Public GQL web client** (user's choice; recommendation was Helix)
Rationale: no secret on the POC server; same client the repo already uses for channel search. Pattern: a `src/twitch-search.ts`-style query with `stream { game { id name } title previewImageURL(width:1920,height:1080) }`; the preview JPEG comes from the public CDN.
Discarded: A (Helix app token: documented but needs the secret), C (embedded player only: no AI hint).

### Q4. Final decision → **A. Always the operator**
Rationale: an AI or ordering mistake never links the wrong account. Pattern: "Vincular" is a deliberate tap on one candidate; the hint only highlights.
Discarded: B (auto-select when everything matches), C (fully automatic).

### Q5. Lookalikes → **A. Show with a text warning, sorted last**
Rationale: nothing is hidden; the warning is text plus icon, never color only.
```ts
lookalike('Kingen#ΚR1') // 'El tag usa una letra griega (Κ) en lugar de K'
```
Discarded: B (hide by default: could hide the real account on a false positive), C (no handling).

### Q6. Not live / not in game → **B. Block linking until verified live** (user's choice; recommendation was link-and-verify-later)
Rationale: only accounts seen in a live game while the channel streams LoL get linked. Pattern: `saveLink` rejects new accounts without a fresh verification token; the UI explains "Esperá a que @canal esté en partida para vincular".
Implication to confirm in the plan: this also applies to a second/third account of the same channel (the streamer must be playing on it) and to Riot IDs typed with their tag.
Discarded: A (link marked unverified), C (link and verify in the background).

### Q8. Model for the champion hint → **`gemini-decision-1` (OpenCode Go decision model)** (revised by the user on 2026-12-02; first answer was a Go chat vision model)
Rationale: decision models are Go's documented path for scripts ("Decision and embedding requests don't need `x-opencode-session`, so any client, such as … a script, can call them with your Go key"), so there is no risk of the key being limited for non-agent traffic; the answer comes with a probability. Cost: $0.10 per 1M input tokens, output free, list price with its own $10/month cap on Go — well under $0.001 per check. Not yet verified with a real call; no accuracy data; decision-model retention not published (Gemini chat models: up to 55 days).
Pattern (System One request, two questions in one call — user confirmed 2026-12-02):
```ts
// POST https://opencode.ai/inference/go/systemone/v1/systemone   Authorization: Bearer $OPENCODE_API_KEY
{ model: process.env.LOL_VISION_MODEL ?? 'gemini-decision-1',
  state: [{ type: 'text', text: 'Captura reciente de un stream de Twitch de League of Legends.' },
          { type: 'image_url', image_url: { url: previewDataUrl } }],
  questions: {
    own_game: { type: 'noul',
      instructions: '¿La imagen muestra al streamer jugando su propia partida (HUD de jugador abajo al centro con su campeón, habilidades y oro), y no espectando, en una repetición, en el menú o mirando otro stream?' },
    champion: { type: 'choice',
      instructions: '¿Qué campeón controla el jugador? Mirá el retrato redondo del HUD abajo al centro.',
      criteria: { Ahri: 'El jugador controla a Ahri', Vex: 'El jugador controla a Vex',
                  none: 'No se ve un HUD de jugador o el campeón no es ninguno de estos' } } } }
// → { own_game: { value: true, probability: 0.94 }, champion: { value: 'Ahri', probability: 0.91 } }
```
`criteria` holds only the champions of in-game candidates (1–3) plus `none`, never the full roster. Hint rule: "coincide con el stream" only when `own_game` is true and `champion` names a candidate's champion with high probability (threshold set from the labeled set); otherwise "sin pista". `own_game` exists because live research found LoL-category streams on a quiz page, in spectator mode, and watching another streamer.
Accuracy is checked during implementation with ~20 labeled real previews; `LOL_VISION_MODEL` allows `gpt-6-luna-decision` as a fallback.
Discarded: Go chat vision models (e.g. `qwen3.8-flash`: Go discount, but outside Go's intended use for scripts), trying both decision models as the default setup, Claude vision (user excluded it).

Research behind Q8 (opencode.ai/docs/go and `GET https://opencode.ai/inference/go/v1/models`, 2026-12-02):

| Model | Type | Image input | Price / 1M in | Intended for scripts? |
|---|---|---|---|---|
| `gemini-decision-1` | decision | yes (+ video, audio, PDF) | $0.10 | yes |
| `gpt-6-luna-decision` | decision | yes | $0.10 | yes |
| `qwen3.8-flash`, `glm-5.3-flash`, `hy4-flash`, `deepseek-v4.1-flash`, `gpt-6-luna`, `claude-haiku-5-5`… | chat | yes | $0.07–0.15 | no: coding-agent traffic with session id |

## Patterns to follow

Dependency injection for OP.GG clients (current):

```ts
// src/lol/lol-markets.ts
export type LolDeps = {
  live: { status(player: RiotId, region: LolRegion): Promise<LiveStatus> };
  history: { recentMatches(player: RiotId, region: LolRegion, limit?: number): Promise<LolMatch[]> };
  profiles?: { profile(player: RiotId, region: LolRegion): Promise<LolProfile> };
  publish(prediction: Prediction): Promise<unknown>;
};
```

Proposed extension:

```ts
export type LolDeps = {
  // ...existing
  search?: { accounts(name: string, region: LolRegion, page?: number): Promise<LolCandidate[]> };
  stream?: { info(login: string): Promise<TwitchStreamInfo> };
  vision?: { champion(image: Uint8Array, candidates: string[]): Promise<string | 'unknown'> };
};
```

Operator route pattern (current, bridge-token protected):

```ts
app.post('/api/lol/lookup', route(async (req, res) => res.json(await lol.lookup(req.body))));
// proposed
app.post('/api/lol/search', route(async (req, res) => res.json(await lol.search(req.body))));
app.post('/api/lol/verify', route(async (req, res) => res.json(await lol.verify(req.body))));
```

Live parsing pattern: extend `parseLiveGamePayload` participant mapping (`src/lol/opgg-live.ts:45-65`) instead of a new scraper; test with a saved RSC fixture like `tests/fixtures/opgg-live-ingame.rsc`.
