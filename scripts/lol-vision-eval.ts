/**
 * Measures the champion hint on real streams (design Q8). Takes live League of Legends
 * channels from Twitch, finds their accounts on lolpros, and uses OP.GG's live game as the
 * label: the champion the channel's account is playing right now. The model gets that
 * champion plus two distractors (shuffled). Channels whose accounts are not in a game are
 * still sent, to check that `own_game` / `none` come back.
 *
 *   OPENCODE_API_KEY=… npx tsx scripts/lol-vision-eval.ts [maxChannels=25] [model]
 *
 * Images are kept only in memory and never written to disk (Twitch storage terms).
 */
import { ChampionVision } from '../src/lol/champion-vision.js';
import { Lolpros } from '../src/lol/lolpros.js';
import { OpggLiveGame } from '../src/lol/opgg-live.js';
import { parseRiotId } from '../src/lol/opgg-mcp.js';
import { TWITCH_CLIENT_ID } from '../src/prediction.js';
import { TwitchStream, LOL_TWITCH_GAME_ID } from '../src/twitch-stream.js';

const apiKey = process.env.OPENCODE_API_KEY;
if (!apiKey) { console.error('Falta OPENCODE_API_KEY.'); process.exit(1); }
const max = Number(process.argv[2] ?? 25);
const vision = new ChampionVision({ apiKey, model: process.argv[3] ?? process.env.LOL_VISION_MODEL, minProbability: 0 });
const stream = new TwitchStream(), lolpros = new Lolpros(), live = new OpggLiveGame();
const ROSTER = ['Ahri', 'Lee Sin', 'Jinx', 'Thresh', 'Yasuo', 'Lux', 'Darius', 'Kai\'Sa', 'Ezreal', 'Vex', 'Garen', 'Viego', 'Sett', 'Nami', 'Ornn', 'Zed'];

async function liveLolChannels(total: number): Promise<string[]> {
  const query = 'query PlotEval($first:Int!,$after:Cursor){game(id:"' + LOL_TWITCH_GAME_ID + '"){streams(first:$first,after:$after){edges{cursor node{broadcaster{login}}}}}}';
  const logins: string[] = [];
  let after: string | undefined;
  while (logins.length < total) {
    const response = await fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-ID': TWITCH_CLIENT_ID, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { first: 100, ...(after ? { after } : {}) } }) });
    const data = await response.json() as { data?: { game?: { streams?: { edges?: Array<{ cursor?: string; node?: { broadcaster?: { login?: string } } }> } } } };
    const edges = data.data?.game?.streams?.edges ?? [];
    logins.push(...edges.flatMap(e => e.node?.broadcaster?.login ? [e.node.broadcaster.login] : []));
    after = edges.at(-1)?.cursor;
    if (!after || !edges.length) break;
  }
  return [...new Set(logins)];
}

type Row = { channel: string; label: string; account?: string; ownGame?: string; answer?: string; probability?: number; correct?: boolean; ms: number; error?: string };
const rows: Row[] = [];
const channels = await liveLolChannels(Number(process.env.EVAL_SCAN ?? 400));
console.log(`${channels.length} canales en vivo en LoL; probando hasta ${max} con cuentas en lolpros.`);
const onlyPlaying = process.env.EVAL_ONLY_PLAYING === '1';
for (const channel of channels) {
  if (rows.length >= max) break;
  const accounts = await lolpros.accountsForTwitch(channel).catch(() => []);
  if (!accounts.length) continue;
  const info = await stream.info(channel).catch(() => undefined);
  if (!info?.previewImageUrl) continue;
  // Label: the first of the channel's accounts OP.GG shows in a game now.
  let label = 'none', account: string | undefined;
  for (const a of accounts.slice(0, 6)) {
    const status = await live.status(parseRiotId(a.riotId), a.region).catch(() => undefined);
    if (status?.inGame) {
      const me = status.game.participants.find(p => `${p.gameName}#${p.tagLine}`.toLowerCase().replace(/\s/g, '') === a.riotId.toLowerCase().replace(/\s/g, ''));
      if (me?.champion) { label = me.champion; account = a.riotId; break; }
    }
  }
  if (onlyPlaying && label === 'none' && rows.filter(r => r.label === 'none').length >= 5) continue;
  const preview = await stream.preview(info.previewImageUrl).catch(() => undefined);
  if (!preview) continue;
  const distractors = ROSTER.filter(c => c !== label).sort(() => Math.random() - 0.5).slice(0, label === 'none' ? 3 : 2);
  const options = [...(label === 'none' ? [] : [label]), ...distractors].sort(() => Math.random() - 0.5);
  const started = Date.now();
  const hint = await vision.check(preview.dataUrl, options);
  const answer = hint.champion?.value;
  const row: Row = { channel, label, account, ownGame: hint.ownGame ? `${hint.ownGame.value}${hint.ownGame.probability !== undefined ? ` ${hint.ownGame.probability.toFixed(2)}` : ''}` : undefined, answer, probability: hint.champion?.probability, correct: hint.error ? undefined : answer === label, ms: Date.now() - started, ...(hint.error ? { error: hint.error } : {}) };
  rows.push(row);
  console.log(JSON.stringify(row));
}

const scored = rows.filter(r => r.correct !== undefined);
const playing = scored.filter(r => r.label !== 'none'), idle = scored.filter(r => r.label === 'none');
const pct = (list: Row[]) => list.length ? `${Math.round(100 * list.filter(r => r.correct).length / list.length)} % (${list.filter(r => r.correct).length}/${list.length})` : 'sin casos';
console.log('\nResumen');
console.log(`  en partida (campeón correcto): ${pct(playing)}`);
console.log(`  sin partida propia (respondió none): ${pct(idle)}`);
console.log(`  errores del modelo: ${rows.length - scored.length}`);
for (const threshold of [0.5, 0.6, 0.7, 0.8, 0.9]) {
  const confident = playing.filter(r => (r.probability ?? 0) >= threshold);
  console.log(`  umbral ${threshold}: ${confident.length} pistas, ${pct(confident)} correctas`);
}
console.log(`  latencia media: ${Math.round(rows.reduce((n, r) => n + r.ms, 0) / Math.max(1, rows.length))} ms`);
