import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { parseLiveGamePayload, rscFromHtml, type LiveStatus } from '../src/lol/opgg-live.js';
import { advance, LolMarkets, predictionsFor, statLines, RESULT_GRACE_MS, START_GRACE_MS, type LolLink } from '../src/lol/lol-markets.js';
import type { LolMatch } from '../src/lol/opgg-mcp.js';
import { Points } from '../src/points.js';

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const topking = { gameName: 'TOPKING', tagLine: 'asd' };

test('reads a real OP.GG live game and a real "not in game" answer', async () => {
  const live = parseLiveGamePayload(await fixture('opgg-live-ingame.rsc'), topking);
  assert.equal(live.inGame, true);
  if (!live.inGame) return;
  assert.equal(live.game.id, 'm_eaDVNbCj9RubGO4m0f7SL3_m9-M8gdDSByGq0ZElE=');
  assert.equal(live.game.startedAt.toISOString(), '2026-12-02T13:17:20.000Z');
  assert.equal(live.game.gameType, 'ARAM_MAYHEM');
  assert.equal(live.game.participants.length, 10);
  assert.ok(live.game.participants.some(p => p.gameName === 'TOPKING' && p.champion === 'Lee Sin'));

  const offline = parseLiveGamePayload(await fixture('opgg-live-offline.rsc'), { gameName: 'Meph', tagLine: 'LAS' });
  assert.deepEqual(offline, { inGame: false, fetchedAt: new Date(1796218203320) });
});

test('never attributes a live game to a player who is not in it', async () => {
  assert.throws(() => parseLiveGamePayload('{"other":1}', topking), /no devolvió el estado/);
  const text = await fixture('opgg-live-ingame.rsc');
  assert.throws(() => parseLiveGamePayload(text, { gameName: 'Someone', tagLine: 'ELSE' }), /no incluye/);
});

test('rebuilds the RSC payload from the HTML push chunks', async () => {
  const payload = await fixture('opgg-live-offline.rsc');
  const half = Math.floor(payload.length / 2);
  const html = `<html><script>self.__next_f.push([0])</script><script>self.__next_f.push([1,${JSON.stringify(payload.slice(0, half))}])</script>`
    + `<script>self.__next_f.push([1,${JSON.stringify(payload.slice(half))}])</script></html>`;
  assert.equal(rscFromHtml(html), payload);
  assert.throws(() => rscFromHtml('<html></html>'), /sin datos/);
});

// ---------------------------------------------------------------------------
// Round state machine
// ---------------------------------------------------------------------------

const T0 = Date.UTC(2026, 11, 2, 20, 0);
const min = (m: number) => T0 + m * 60_000;
const notInGame: LiveStatus = { inGame: false, fetchedAt: new Date(T0) };
const inGame = (id: string, startMinute: number, gameType = 'SOLORANKED'): LiveStatus =>
  ({ inGame: true, fetchedAt: new Date(T0), game: { id, startedAt: new Date(min(startMinute)), gameType, map: 'SUMMONERS_RIFT', participants: [] } });
const match = (over: Partial<LolMatch> & { id: string; start: number }): LolMatch => {
  const lengthSeconds = over.lengthSeconds ?? 1800;
  return { gameType: 'SOLORANKED', result: 'WIN', champion: 'Ahri', kills: 7, deaths: 2, assists: 5, lengthSeconds, startedAt: new Date(min(over.start)), endedAt: new Date(min(over.start) + lengthSeconds * 1000), ...over };
};
const link = (over: Partial<LolLink> = {}): LolLink => ({ channel: 'streamer', accounts: [{ riotId: 'Meph#LAS', region: 'LAS' }], autoOpen: true, live: [], windowSeconds: 600, queues: ['SOLORANKED', 'FLEXRANKED'], linkedAt: new Date(T0).toISOString(), history: [], ...over });

/** `live` applies to every account, or per Riot game name when given a map. */
function deps(live: LiveStatus | Error | Record<string, LiveStatus | Error>, matches: LolMatch[] | Record<string, LolMatch[]> = []) {
  const calls = { history: 0, historyFor: [] as string[] };
  const pick = <T,>(value: T | Record<string, T>, name: string): T => value && typeof value === 'object' && !('inGame' in (value as object)) && !(value instanceof Error) && !Array.isArray(value) ? (value as Record<string, T>)[name] : value as T;
  return {
    calls,
    live: { status: async (player: { gameName: string }) => { const v = pick(live, player.gameName); if (v instanceof Error) throw v; return v as LiveStatus; } },
    history: { recentMatches: async (player: { gameName: string }) => { calls.history++; calls.historyFor.push(player.gameName); const v = pick(matches, player.gameName) as LolMatch[] | Error | undefined; if (v instanceof Error) throw v; return v ?? []; } },
  };
}
async function opened() { return advance(link(), deps(notInGame), min(0)); }

test('opens a market only when the player is known to be out of a game', async () => {
  const open = await opened();
  assert.equal(open.round?.status, 'ACTIVE');
  assert.match(open.round!.predictionId, /^lol-[0-9a-f]{24}$/);
  assert.equal((await advance(link(), deps(inGame('g1', -5)), min(0))).round, undefined, 'mid-game: wait');
  const unknown = await advance(link(), deps(new Error('HTTP 503')), min(0));
  assert.equal(unknown.round, undefined, 'OP.GG down: never guess');
  assert.match(unknown.lastError!, /503/);
});

test('closes bets when an eligible game starts and ignores other queues', async () => {
  const open = await opened();
  const aram = await advance(open, deps(inGame('a1', 2, 'ARAM')), min(2));
  assert.equal(aram.round?.status, 'ACTIVE');
  const locked = await advance(open, deps(inGame('g1', 3)), min(3));
  assert.equal(locked.round?.status, 'LOCKED');
  assert.equal(locked.round?.gameId, 'g1');
  assert.equal(locked.round?.lockedAt, new Date(min(3)).toISOString());
});

test('cancels when the game started before the market opened', async () => {
  const open = await opened();
  const result = await advance(open, deps(inGame('g0', -1)), min(1));
  assert.equal(result.round?.status, 'CANCELED');
  assert.match(result.round!.reason!, /ya estaba en partida/);
});

test('locks when the window ends and refunds if no game starts in the grace period', async () => {
  const open = await opened();
  const expired = await advance(open, deps(notInGame), min(10));
  assert.equal(expired.round?.status, 'LOCKED');
  assert.equal(expired.round?.lockedAt, new Date(min(10)).toISOString());
  const late = await advance(expired, deps(inGame('g2', 12)), min(12));
  assert.equal(late.round?.gameId, 'g2', 'a game starting during the grace period still counts');
  const refunded = await advance(expired, deps(notInGame), min(10) + START_GRACE_MS);
  assert.equal(refunded.round?.status, 'CANCELED');
});

test('waits while the game is live, then resolves from the match history by game id', async () => {
  const locked = await advance(await opened(), deps(inGame('g1', 3)), min(3));
  const stillPlaying = deps(inGame('g1', 3));
  assert.equal((await advance(locked, stillPlaying, min(20))).round?.status, 'LOCKED');
  assert.equal(stillPlaying.calls.history, 0, 'no history calls during the game');

  const lost = await advance(locked, deps(notInGame, [match({ id: 'g1', start: 3, result: 'LOSE', kills: 1 })]), min(40));
  assert.equal(lost.round?.status, 'RESOLVED');
  assert.equal(lost.round?.winningOutcomeId, 'lose');
  assert.equal(lost.round?.result?.kills, 1);
  const [prediction] = predictionsFor(lost, lost.round!);
  assert.equal(prediction.status, 'RESOLVED');
  assert.deepEqual(prediction.outcomes.map(o => o.id), ['win', 'lose']);
});

test('falls back to the start time, voids remakes and gives up after the result grace', async () => {
  const locked = await advance(await opened(), deps(inGame('g1', 3)), min(3));
  const byTime = await advance(locked, deps(notInGame, [match({ id: 'other-id', start: 4 })]), min(40));
  assert.equal(byTime.round?.winningOutcomeId, 'win');
  const remake = await advance(locked, deps(notInGame, [match({ id: 'g1', start: 3, lengthSeconds: 200 })]), min(10));
  assert.equal(remake.round?.status, 'CANCELED');
  assert.match(remake.round!.reason!, /remake/);
  assert.equal((await advance(locked, deps(notInGame, []), min(3) + RESULT_GRACE_MS - 1)).round?.status, 'LOCKED');
  assert.equal((await advance(locked, deps(notInGame, []), min(3) + RESULT_GRACE_MS)).round?.status, 'CANCELED');
});

test('archives a finished round and opens the next one', async () => {
  const done = await advance(await advance(await opened(), deps(inGame('g1', 3)), min(3)), deps(notInGame, [match({ id: 'g1', start: 3 })]), min(40));
  const next = await advance(done, deps(notInGame), min(41));
  assert.equal(next.history[0].status, 'RESOLVED');
  assert.equal(next.round?.status, 'ACTIVE');
  assert.notEqual(next.round?.predictionId, done.round?.predictionId);
});

// ---------------------------------------------------------------------------
// End to end with the real points ledger (real clock: Points checks bet windows with Date.now)
// ---------------------------------------------------------------------------

test('a viewer bets on the market, the game ends, and the winner is paid in points', async () => {
  const dir = await mkdtemp(`${tmpdir()}/lol-markets-`);
  try {
    const points = new Points(dir); await points.load();
    // Start 20 min in the past so every simulated step stays at or before real time.
    let now = Date.now() - 20 * 60_000;
    let live: LiveStatus = { inGame: false, fetchedAt: new Date(now) };
    let history: LolMatch[] = [];
    const lol = new LolMarkets(dir, { live: { status: async () => live }, history: { recentMatches: async () => history }, publish: p => points.accept(p), now: () => now });
    await lol.load();
    await lol.saveLink({ channel: 'StreamerLoL', accounts: [{ riotId: 'Meph#LAS', region: 'las' }] });
    await assert.rejects(lol.saveLink({ channel: 'x', accounts: [{ riotId: 'sin-tag', region: 'LAS' }] }), /Riot ID/);

    await lol.tick();
    const market = points.markets().find(m => m.prediction.id.startsWith('lol-'))!;
    assert.equal(market.phase, 'open');
    assert.equal(market.prediction.channel, 'streamerlol');

    const viewer = await points.createAccount();
    await points.linkTwitch(viewer.token, { id: '999', login: 'viewer', displayName: 'Viewer', linkedAt: new Date().toISOString() });
    await points.bet(viewer.token, market.key, 'win', 1000, randomUUID());

    now += 60_000;
    live = { inGame: true, fetchedAt: new Date(now), game: { id: 'G1', startedAt: new Date(now - 5_000), gameType: 'SOLORANKED', map: 'SUMMONERS_RIFT', participants: [] } };
    await lol.tick();
    assert.equal(points.market(market.key).phase, 'locked');
    await assert.rejects(points.bet(viewer.token, market.key, 'win', 10, randomUUID()), /Betting is closed/);

    now += 18 * 60_000;
    live = { inGame: false, fetchedAt: new Date(now) };
    history = [{ id: 'G1', startedAt: new Date(now - 18 * 60_000 - 5_000), endedAt: new Date(now - 60_000), lengthSeconds: 1025, gameType: 'SOLORANKED', result: 'WIN', champion: 'Vex', kills: 9, deaths: 1, assists: 4 }];
    await lol.tick();
    const resolved = points.market(market.key);
    assert.equal(resolved.phase, 'resolved');
    assert.equal(resolved.prediction.winningOutcomeId, 'win');

    // The next round opens on the following tick, and the state survives a restart.
    now += 60_000;
    await lol.tick();
    assert.equal(lol.links()[0].lastError, undefined);
    const reloaded = new LolMarkets(dir, { live: { status: async () => live }, history: { recentMatches: async () => history }, publish: p => points.accept(p), now: () => now });
    await reloaded.load();
    const [saved] = reloaded.links();
    assert.equal(saved.history[0].winningOutcomeId, 'win');
    assert.equal(saved.round?.status, 'ACTIVE');
    assert.equal(points.pendingSources().length, 0, 'LoL markets are never re-read from Twitch');
  } finally { await rm(dir, { recursive: true }); }
});

test('one streamer whose OP.GG call hangs does not freeze the others', async () => {
  const dir = await mkdtemp(`${tmpdir()}/lol-deadline-`);
  const errors: string[] = []; const original = console.error; console.error = (m: string) => { errors.push(m); };
  try {
    const published: string[] = [];
    const lol = new LolMarkets(dir, {
      live: { status: async (player) => player.gameName === 'Stuck' ? new Promise<LiveStatus>(() => {}) : { inGame: false, fetchedAt: new Date() } },
      history: { recentMatches: async () => [] },
      publish: async p => { published.push(p.channel); },
      deadlineMs: 50,
    });
    await lol.load();
    await lol.saveLink({ channel: 'stuck', accounts: [{ riotId: 'Stuck#KR1', region: 'KR' }] });
    await lol.saveLink({ channel: 'fine', accounts: [{ riotId: 'Fine#KR1', region: 'KR' }] });
    await lol.tick();
    assert.deepEqual(published, ['fine']);
    const byChannel = Object.fromEntries(lol.links().map(l => [l.channel, l]));
    assert.equal(byChannel.fine.round?.status, 'ACTIVE');
    assert.equal(byChannel.stuck.round, undefined);
    assert.match(byChannel.stuck.lastError!, /tardó más de/);
    assert.match(errors.join('\n'), /stuck/);
  } finally { console.error = original; await rm(dir, { recursive: true }); }
});

// ---------------------------------------------------------------------------
// Several Riot accounts per channel and operator controls
// ---------------------------------------------------------------------------

const twoAccounts = (over: Partial<LolLink> = {}) => link({ accounts: [{ riotId: 'Main#LAS', region: 'LAS' }, { riotId: 'Smurf#LAS', region: 'LAS' }], ...over });

test('with several accounts: opens only when all are out, and the first ranked on any of them decides', async () => {
  assert.equal((await advance(twoAccounts(), deps({ Main: notInGame, Smurf: inGame('s0', -2, 'ARAM') }), min(0))).round, undefined, 'an ARAM on the smurf keeps the market closed');
  assert.equal((await advance(twoAccounts(), deps({ Main: notInGame, Smurf: new Error('timeout') }), min(0))).round, undefined, 'one unknown account: never guess');
  const open = await advance(twoAccounts(), deps(notInGame), min(0));
  assert.equal(open.round?.status, 'ACTIVE');

  const locked = await advance(open, deps({ Main: notInGame, Smurf: inGame('s1', 4) }), min(4));
  assert.equal(locked.round?.riotId, 'Smurf#LAS');
  assert.equal(locked.round?.gameId, 's1');
  assert.equal(locked.live.find(l => l.riotId === 'Smurf#LAS')?.inGame, true);

  const history = deps({ Main: notInGame, Smurf: notInGame }, { Smurf: [match({ id: 's1', start: 4, result: 'LOSE' })], Main: [] });
  const resolved = await advance(locked, history, min(40));
  assert.equal(resolved.round?.winningOutcomeId, 'lose');
  assert.deepEqual(history.calls.historyFor, ['Smurf'], 'the result is read from the account that played');
});

test('auto-open off waits for the operator', async () => {
  assert.equal((await advance(link({ autoOpen: false }), deps(notInGame), min(0))).round, undefined);
});

async function operatorFixture(live: () => LiveStatus | Record<string, LiveStatus>) {
  const dir = await mkdtemp(`${tmpdir()}/lol-operator-`);
  const published: Array<{ id: string; status: string; winningOutcomeId?: string | null }> = [];
  let now = min(0);
  const lookups: string[] = [];
  const base = deps(notInGame);
  const lol = new LolMarkets(dir, {
    live: { status: async (player) => { const v = live(); return ('inGame' in v ? v : (v as Record<string, LiveStatus>)[player.gameName]) as LiveStatus; } },
    history: base.history,
    profiles: { profile: async (player, region) => { lookups.push(player.gameName); if (player.gameName === 'Ghost') throw new Error('No encontramos Ghost#LAS en LAS.'); return { riotId: `${player.gameName}#${player.tagLine.toUpperCase()}`, region, level: 300, iconUrl: null, ranks: { SOLORANKED: 'DIAMOND 2 · 40 LP' } }; } },
    publish: async p => { published.push({ id: p.id, status: p.status, winningOutcomeId: p.winningOutcomeId }); },
    now: () => now,
  });
  await lol.load();
  return { dir, lol, published, lookups, advanceTo: (ms: number) => { now = ms; } };
}

test('operator opens, closes and cancels; the deadline for a game starts at the manual close', async () => {
  let live: LiveStatus = notInGame;
  const f = await operatorFixture(() => live);
  try {
    await f.lol.saveLink({ channel: 'Canal', displayName: 'El Canal', autoOpen: false, accounts: [{ riotId: 'Main#las', region: 'LAS' }] });
    assert.equal(f.lol.links()[0].accounts[0].riotId, 'Main#LAS', 'Riot ID normalized from OP.GG');
    assert.equal(f.lol.links()[0].accounts[0].profile?.ranks.SOLORANKED, 'DIAMOND 2 · 40 LP');

    live = inGame('g0', -1);
    await assert.rejects(f.lol.operate('canal', 'open'), /está en partida/);
    live = notInGame;
    const opened = await f.lol.operate('canal', 'open');
    assert.equal(opened.round?.openedBy, 'operator');
    await assert.rejects(f.lol.operate('canal', 'open'), /Ya hay un mercado/);

    f.advanceTo(min(2));
    const closed = await f.lol.operate('canal', 'lock');
    assert.equal(closed.round?.status, 'LOCKED');
    assert.equal(closed.round?.closedBy, 'operator');
    await assert.rejects(f.lol.operate('canal', 'lock'), /ya están cerradas/);

    f.advanceTo(min(2) + START_GRACE_MS);
    await f.lol.tick();
    assert.equal(f.lol.links()[0].round?.status, 'CANCELED', '15 min after the manual close, not the 10 min window');

    await f.lol.operate('canal', 'open');
    const cancelled = await f.lol.operate('canal', 'cancel');
    assert.equal(cancelled.round?.status, 'CANCELED');
    assert.match(cancelled.round!.reason!, /operador/);
    assert.deepEqual(f.published.map(p => p.status), ['ACTIVE', 'LOCKED', 'CANCELED', 'ACTIVE', 'CANCELED']);
    assert.equal(f.lol.links()[0].history[0].status, 'CANCELED', 'reopening archived the previous round');

    await f.lol.setAutoOpen('canal', true);
    assert.equal(f.lol.links()[0].autoOpen, true);
  } finally { await rm(f.dir, { recursive: true }); }
});

test('linking validates accounts, rejects duplicates and protects the account in play', async () => {
  let live: LiveStatus = notInGame;
  const f = await operatorFixture(() => live);
  try {
    await assert.rejects(f.lol.saveLink({ channel: 'a', accounts: [{ riotId: 'Ghost#LAS', region: 'LAS' }] }), /No encontramos/);
    await assert.rejects(f.lol.saveLink({ channel: 'a', accounts: [{ riotId: 'Main#LAS', region: 'LAS' }, { riotId: 'main#las', region: 'LAS' }] }), /repetida/);
    await f.lol.saveLink({ channel: 'a', accounts: [{ riotId: 'Main#LAS', region: 'LAS' }] });
    await assert.rejects(f.lol.saveLink({ channel: 'b', accounts: [{ riotId: 'MAIN#LAS', region: 'LAS' }] }), /ya está vinculada a @a/);

    await f.lol.saveLink({ channel: 'a', accounts: [{ riotId: 'Main#LAS', region: 'LAS' }, { riotId: 'Smurf#LAS', region: 'LAS' }] });
    assert.deepEqual(f.lookups, ['Ghost', 'Main', 'Smurf'], 'duplicates fail before OP.GG, and linked accounts are not looked up again');
    await f.lol.tick();
    f.advanceTo(min(1));
    live = inGame('g1', 1);
    await f.lol.tick();
    assert.equal(f.lol.links()[0].round?.gameId, 'g1');
    await assert.rejects(f.lol.saveLink({ channel: 'a', accounts: [{ riotId: 'Smurf#LAS', region: 'LAS' }] }), /No se puede quitar Main#LAS/);
    await f.lol.saveLink({ channel: 'a', accounts: [{ riotId: 'Main#LAS', region: 'LAS' }] });
    assert.equal(f.lol.links()[0].round?.gameId, 'g1', 'editing keeps the round in progress');
  } finally { await rm(f.dir, { recursive: true }); }
});

test('migrates version 1 state (one Riot ID per channel)', async () => {
  const dir = await mkdtemp(`${tmpdir()}/lol-migrate-`);
  try {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(`${dir}/lol-markets.json`, JSON.stringify({ version: 1, links: { old: { channel: 'old', riotId: 'Meph#LAS', region: 'LAS', windowSeconds: 1800, queues: ['SOLORANKED'], linkedAt: new Date(T0).toISOString(), history: [{ predictionId: 'lol-x', createdAt: new Date(T0).toISOString(), windowSeconds: 1800, status: 'RESOLVED', winningOutcomeId: 'win' }] } } }));
    const lol = new LolMarkets(dir, { ...deps(notInGame), publish: async () => {} });
    await lol.load();
    const [migrated] = lol.links();
    assert.deepEqual(migrated.accounts, [{ riotId: 'Meph#LAS', region: 'LAS' }]);
    assert.equal(migrated.autoOpen, true);
    assert.equal(migrated.history[0].openedBy, 'auto');
    assert.equal('riotId' in migrated, false);
  } finally { await rm(dir, { recursive: true }); }
});

// ---------------------------------------------------------------------------
// Kills, deaths and assists over/under markets
// ---------------------------------------------------------------------------

test('stat lines use the last ranked games across accounts, skip remakes and end in .5', async () => {
  const two = link({ accounts: [{ riotId: 'Meph#LAS', region: 'LAS' }, { riotId: 'Smurf#LAS', region: 'LAS' }] });
  const { stats, error } = await statLines(two, deps(notInGame, {
    Meph: [match({ id: 'a', start: -100, kills: 6, deaths: 3, assists: 8 }), match({ id: 'r', start: -50, kills: 30, lengthSeconds: 200 }), match({ id: 'n', start: -40, kills: 30, gameType: 'ARAM' })],
    Smurf: [match({ id: 'b', start: -200, kills: 4, deaths: 5, assists: 10 }), match({ id: 'c', start: -300, kills: 8, deaths: 4, assists: 6 })],
  }));
  assert.equal(error, undefined);
  assert.deepEqual(stats, [
    { stat: 'kills', line: 6.5, average: 6, games: 3 },
    { stat: 'deaths', line: 4.5, average: 4, games: 3 },
    { stat: 'assists', line: 8.5, average: 8, games: 3 },
  ]);
  // Too few games: only the win market; a failing account is reported, not fatal.
  const few = await statLines(two, deps(notInGame, { Meph: [match({ id: 'a', start: -100 })], Smurf: new Error('timeout') as never }));
  assert.deepEqual(few.stats, []);
  assert.match(few.error!, /Smurf#LAS/);
});

test('a round opens four markets that lock and resolve together from the same game', async () => {
  const dir = await mkdtemp(`${tmpdir()}/lol-stats-`);
  try {
    const points = new Points(dir); await points.load();
    let now = Date.now() - 20 * 60_000;
    let live: LiveStatus = { inGame: false, fetchedAt: new Date(now) };
    const past = (n: number, kills: number, deaths: number, assists: number): LolMatch => ({ id: `p${n}`, startedAt: new Date(now - (n + 1) * 3_600_000), endedAt: new Date(now - n * 3_600_000 - 1_000), lengthSeconds: 1800, gameType: 'SOLORANKED', result: 'WIN', champion: 'Ahri', kills, deaths, assists });
    let history: LolMatch[] = [past(1, 5, 3, 7), past(2, 7, 5, 9), past(3, 6, 4, 8)];
    const lol = new LolMarkets(dir, { live: { status: async () => live }, history: { recentMatches: async () => history }, publish: p => points.accept(p), now: () => now });
    await lol.load();
    await lol.saveLink({ channel: 'StreamerLoL', displayName: 'Meph', accounts: [{ riotId: 'Meph#LAS', region: 'LAS' }] });
    await lol.tick();
    const markets = () => points.markets().filter(m => m.prediction.id.startsWith('lol-'));
    assert.deepEqual(markets().map(m => m.prediction.title).sort(), [
      '¿Meph gana su próxima partida ranked de LoL?',
      '¿Meph hace más de 6,5 kills en su próxima ranked?',
      '¿Meph hace más de 8,5 asistencias en su próxima ranked?',
      '¿Meph muere más de 4,5 veces en su próxima ranked?',
    ]);
    const kills = markets().find(m => m.prediction.id.endsWith('-kills'))!;
    assert.deepEqual(kills.prediction.outcomes.map(o => o.title), ['Más de 6,5', 'Menos de 6,5']);
    const viewer = await points.createAccount();
    await points.linkTwitch(viewer.token, { id: '998', login: 'fan', displayName: 'Fan', linkedAt: new Date().toISOString() });
    await points.bet(viewer.token, kills.key, 'over', 500, randomUUID());

    now += 60_000;
    live = { inGame: true, fetchedAt: new Date(now), game: { id: 'G1', startedAt: new Date(now - 5_000), gameType: 'SOLORANKED', map: 'SUMMONERS_RIFT', participants: [] } };
    await lol.tick();
    assert.ok(markets().every(m => m.phase === 'locked'));

    now += 30 * 60_000;
    live = { inGame: false, fetchedAt: new Date(now) };
    history = [{ id: 'G1', startedAt: new Date(now - 30 * 60_000), endedAt: new Date(now - 60_000), lengthSeconds: 1740, gameType: 'SOLORANKED', result: 'LOSE', champion: 'Vex', kills: 9, deaths: 4, assists: 12 }, ...history];
    await lol.tick();
    const roundId = lol.links()[0].round!.predictionId;
    const winners = Object.fromEntries(markets().map(m => [m.prediction.id === roundId ? 'win' : m.prediction.id.slice(roundId.length + 1), m.prediction.winningOutcomeId]));
    assert.deepEqual(winners, { win: 'lose', kills: 'over', deaths: 'under', assists: 'over' });
    assert.ok(markets().every(m => ['resolved', 'void'].includes(m.phase)));
  } finally { await rm(dir, { recursive: true }); }
});

test('a remake refunds every market of the round', async () => {
  const opened = await advance(link({ round: { predictionId: 'lol-x', createdAt: new Date(min(0)).toISOString(), windowSeconds: 600, status: 'LOCKED', openedBy: 'auto', gameId: 'g1', gameStartedAt: new Date(min(3)).toISOString(), riotId: 'Meph#LAS', region: 'LAS', stats: [{ stat: 'kills', line: 6.5, average: 6, games: 5 }] } }),
    deps(notInGame, [match({ id: 'g1', start: 3, lengthSeconds: 200 })]), min(10));
  const predictions = predictionsFor(opened, opened.round!);
  assert.equal(predictions.length, 2);
  assert.ok(predictions.every(p => p.status === 'CANCELED' && p.winningOutcomeId === null));
});
