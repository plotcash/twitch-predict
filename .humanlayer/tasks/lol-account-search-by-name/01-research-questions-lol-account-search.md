---
type: research-questions
---

# Research Questions

1. How does the LoL operator flow work today end to end: the form in `src/ui/lol-operator.tsx` (`StreamerForm`, "Verificar en OP.GG"), the `/api/lol/*` routes in `src/offchain-server.ts`, `LolMarkets.lookup`/`saveLink` in `src/lol/lol-markets.ts`, and the OP.GG clients in `src/lol/opgg-mcp.ts` and `src/lol/opgg-live.ts`? What data does each OP.GG call return (fields, latency, failure modes, rate limits seen), and how are Riot IDs parsed and validated (`parseRiotId`, `LOL_REGIONS`)?
2. What does OP.GG expose today, documented or not, for finding League accounts without a `#tag`: the summoner search used by op.gg's web (`https://lol-api-summoner.op.gg/api/v3/{region}/summoners?riot_id=`), its autocomplete, and the MCP tool `lol_get_pro_player_riot_id`? For each: inputs, response fields, result limits, ordering, how homoglyph/impostor names appear, auth/headers needed, and terms of use.
3. What does OP.GG's live game data (`https://op.gg/lol/summoners/{region}/{name-tag}/ingame`, parsed by `parseLiveGamePayload`) contain per participant (Riot ID, champion id/name, team, spells, runes), and how do champion identifiers map to names and images (Riot Data Dragon / Community Dragon: champion.json, square icons, splash/loading art, versions)? What does the official Riot API (spectator-v5, account-v1) require (keys, production approval, policies on betting)?
4. How can the champion a Twitch streamer is playing be determined from the live stream: Twitch Helix `streams` (`thumbnail_url`, `game_id`, title), stream preview images (size, refresh rate), HLS playback (usher/playlist access tokens, `streamlink`, `ffmpeg` frame capture), and what in-game UI regions identify the player's own champion (HUD bottom-center portrait, scoreboard, loading screen)? What computer-vision approaches exist for this (template matching against champion icons, OCR of summoner names, vision LLMs such as Claude image input), with known accuracy, latency and cost? What do Twitch's developer terms say about capturing/analyzing streams?
5. How does this repo talk to Twitch today (`src/twitch-search.ts`, `src/twitch-source.ts`, `src/twitch-channel.ts`, Helix client credentials, GQL client id in `src/prediction.ts`), and which of those calls could tell whether a channel is live and playing League of Legends?
6. What design system does the operator page use (`public/lol-operator.css`, `public/points-ui.css`, `src/ui/components/button.tsx`, `src/ui/components/input.tsx`): colors with hex codes, typography, spacing, radii, touch targets, mobile-first 360/320 px rules from `AGENTS.md`, and how are lists/suggestions (`.lol-suggestions`) styled?
7. How are the LoL module and operator UI tested today (`tests/lol-markets.test.ts`, `tests/lol-next-game.test.ts`, fixtures `tests/fixtures/opgg-*`), and how do tests stub OP.GG, time and Points?

## Key Context Pointers

- Links: https://op.gg , https://mcp-api.op.gg/mcp , https://lol-api-summoner.op.gg/api/v3/kr/summoners?riot_id=Hide%20on%20bush&hl=en_US , https://developer.riotgames.com/docs/lol , https://developer.riotgames.com/policies/general , https://ddragon.leagueoflegends.com/api/versions.json , https://raw.communitydragon.org , https://dev.twitch.tv/docs/api/reference/#get-streams , https://www.twitch.tv/p/legal/developer-agreement/ , https://docs.anthropic.com (vision)
- Repositories: twitch-predict (this repo)
- Libraries / dependencies: `zod`, `react`, `lucide-react`, `express`, `tsx`, `node:test`, Playwright
- Filepaths: `src/lol/`, `src/ui/lol-operator.tsx`, `public/lol-operator.css`, `src/offchain-server.ts`, `src/twitch-search.ts`, `src/twitch-source.ts`, `src/twitch-channel.ts`, `src/prediction.ts`, `tests/lol-*.test.ts`, `tests/fixtures/opgg-*`, `AGENTS.md`
