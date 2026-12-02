/**
 * Try the LoL "next game" resolver against OP.GG with a real player.
 *
 *   npx tsx scripts/lol-next-game.ts "Nombre#TAG" LAS
 *   npx tsx scripts/lol-next-game.ts "Nombre#TAG" LAS --open-minutes 3 --start-minutes 30 --watch
 *
 * Without --watch it lists recent matches. With --watch it simulates a market that
 * opens now, closes after --open-minutes and requires the game to start within
 * --start-minutes, polling OP.GG every --poll seconds until a decision is reached.
 * Read-only: it never creates markets or moves funds.
 */
import { parseArgs } from 'node:util';
import { LOL_REGIONS, OpggMcpClient, parseRiotId, type LolRegion, type LolMatch } from '../src/lol/opgg-mcp.js';
import { decideNextGame, RESULT_GRACE_MS } from '../src/lol/next-game.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    watch: { type: 'boolean', default: false },
    'open-minutes': { type: 'string', default: '3' },
    'start-minutes': { type: 'string', default: '30' },
    poll: { type: 'string', default: '60' },
  },
});
const [riotIdInput, regionInput = 'LAS'] = positionals;
if (!riotIdInput) { console.error('Uso: tsx scripts/lol-next-game.ts "Nombre#TAG" [REGION] [--watch]'); process.exit(2); }
const region = regionInput.toUpperCase() as LolRegion;
if (!LOL_REGIONS.includes(region)) { console.error(`Región inválida. Opciones: ${LOL_REGIONS.join(', ')}`); process.exit(2); }

const player = parseRiotId(riotIdInput);
const client = new OpggMcpClient();
const line = (m: LolMatch) => `${m.startedAt.toISOString().slice(0,19)}Z → ${m.endedAt.toISOString().slice(11,19)}  ${m.gameType.padEnd(11)} ${m.result.padEnd(5)} ${m.champion.padEnd(12)} ${m.kills}/${m.deaths}/${m.assists}  ${Math.round(m.lengthSeconds / 60)} min`;

const matches = await client.recentMatches(player, region, 10);
console.log(`Últimas partidas de ${player.gameName}#${player.tagLine} (${region}):`);
if (!matches.length) console.log('  (OP.GG no tiene partidas recientes)');
for (const m of matches) console.log('  ' + line(m));

if (values.watch) {
  const openedAt = new Date();
  const closesAt = new Date(openedAt.getTime() + Number(values['open-minutes']) * 60_000);
  const startBy = new Date(openedAt.getTime() + Number(values['start-minutes']) * 60_000);
  const market = { openedAt, closesAt, startBy };
  console.log(`\nMercado simulado: apuestas hasta ${closesAt.toISOString()}, la partida debe empezar antes de ${startBy.toISOString()}, se anula si no hay resultado a las ${new Date(startBy.getTime() + RESULT_GRACE_MS).toISOString()}.`);
  for (;;) {
    let decision;
    try { decision = decideNextGame(market, await client.recentMatches(player, region, 10), new Date()); }
    catch (error) { console.log(`${new Date().toISOString()}  error consultando OP.GG: ${(error as Error).message}`); decision = null; }
    if (decision && decision.status !== 'pending') {
      console.log(`\n${new Date().toISOString()}  Decisión: ${decision.status}`, decision.status === 'resolved' ? decision.outcome : decision.reason);
      if (decision.match) {
        console.log('  ' + line(decision.match));
        const endedAt = decision.match.endedAt.getTime();
        console.log(`  Visible en OP.GG ~${Math.round((Date.now() - endedAt) / 60_000)} min después de terminar (precisión: --poll).`);
      }
      break;
    }
    if (decision) console.log(`${new Date().toISOString()}  esperando partida…`);
    await new Promise(resolve => setTimeout(resolve, Number(values.poll) * 1000));
  }
}
