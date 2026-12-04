import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OpggMcpClient, parseOpggCompact, parseRiotId, toMatches, type LolMatch } from '../src/lol/opgg-mcp.js';
import { decideNextGame, OPGG_INDEX_GRACE_MS, RESULT_GRACE_MS } from '../src/lol/next-game.js';

const fixture = () => readFile(new URL('./fixtures/opgg-summoner-matches.txt', import.meta.url), 'utf8');
const faker = { gameName: 'Hide on bush', tagLine: 'KR1' };

test('parses the real OP.GG compact match history', async () => {
  const matches = toMatches(parseOpggCompact(await fixture()), faker);
  assert.equal(matches.length, 5);
  assert.deepEqual(
    { ...matches[0], endedAt: matches[0].endedAt.toISOString(), startedAt: matches[0].startedAt.toISOString() },
    { id: 'm_eaDVNbCj-PJl0HG2MskNDjLMeO0tzpeHjxSn4RXwE=', endedAt: '2026-10-16T16:53:14.000Z', startedAt: '2026-10-16T16:36:23.000Z', lengthSeconds: 1011, gameType: 'SOLORANKED', result: 'WIN', champion: 'Galio', kills: 7, deaths: 4, assists: 6 },
  );
  assert.equal(matches[1].result, 'LOSE');
  assert.ok(matches.every((m, i) => i === 0 || matches[i - 1].endedAt >= m.endedAt), 'newest first');
  assert.ok(matches.every((m, i) => i === 0 || m.endedAt <= matches[i - 1].startedAt), 'consecutive games do not overlap when created_at is the end time');
});

test('compact parser handles escapes, nulls, empty lists and rejects malformed input', () => {
  assert.deepEqual(parseOpggCompact('class A: s,n,l,b\n\nA("x\\"y \\u00e9",null,[],false)'), { s: 'x"y é', n: null, l: [], b: false });
  assert.throws(() => parseOpggCompact('class A: a,b\n\nA(1)'), /esperaba 2 campos/);
  assert.throws(() => parseOpggCompact('class A: a\n\nB(1)'), /Clase desconocida/);
  assert.throws(() => parseOpggCompact('class A: a\n\nA("open)'), /sin cerrar/);
  assert.throws(() => parseOpggCompact('A(1)'), /formato/);
  assert.deepEqual(toMatches(parseOpggCompact('[]'), faker), []);
});

test('refuses a history that does not contain the requested player', async () => {
  const text = await fixture();
  assert.throws(() => toMatches(parseOpggCompact(text), { gameName: 'Someone', tagLine: 'LAS' }), /no incluye al jugador/);
});

test('parses Riot IDs', () => {
  assert.deepEqual(parseRiotId(' Hide on bush#KR1 '), faker);
  assert.throws(() => parseRiotId('sin-tag'), /Riot ID/);
});

const t = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 20, 0) + minutes * 60_000);
const market = { openedAt: t(0), closesAt: t(5), startBy: t(30) };
const game = (over: Partial<LolMatch> & { at: number }): LolMatch => ({ id: `g${over.at}`, startedAt: t(over.at), endedAt: new Date(t(over.at).getTime() + (over.lengthSeconds ?? 1800) * 1000), lengthSeconds: 1800, gameType: 'SOLORANKED', result: 'WIN', champion: 'Ahri', kills: 1, deaths: 1, assists: 1, ...over });

test('resolves with the first ranked game that starts after betting closes', () => {
  const old = game({ at: -60, result: 'LOSE' });
  const aram = game({ at: 6, gameType: 'ARAM', result: 'LOSE' });
  const target = game({ at: 10, result: 'LOSE' });
  const later = game({ at: 50, result: 'WIN' });
  const decision = decideNextGame(market, [later, target, aram, old], t(60));
  assert.equal(decision.status, 'resolved');
  assert.equal(decision.status === 'resolved' && decision.outcome, 'lose');
  assert.equal(decision.status === 'resolved' && decision.match.id, 'g10');
});

test('accepts games that start within the five-minute close tolerance', () => {
  const decision = decideNextGame(market, [game({ at: 3 })], t(60));
  assert.equal(decision.status, 'resolved');
});

test('voids games that start earlier than the five-minute close tolerance', () => {
  const longerBettingWindow = { ...market, closesAt: t(10) };
  assert.deepEqual(decideNextGame(longerBettingWindow, [game({ at: 4 })], t(60)), { status: 'void', reason: 'started_while_open', match: game({ at: 4 }) });
});

test('waits five minutes after close for OP.GG indexing before resolving', () => {
  assert.deepEqual(decideNextGame(market, [game({ at: 10 })], new Date(market.closesAt.getTime() + OPGG_INDEX_GRACE_MS - 1)), { status: 'pending', reason: 'waiting_for_opgg' });
  assert.equal(decideNextGame(market, [game({ at: 10 })], new Date(market.closesAt.getTime() + OPGG_INDEX_GRACE_MS)).status, 'resolved');
});

test('voids remakes and unknown results', () => {
  assert.equal((decideNextGame(market, [game({ at: 10, lengthSeconds: 200 })], t(60)) as { reason?: string }).reason, 'remake');
  assert.equal((decideNextGame(market, [game({ at: 10, result: 'UNKNOWN' })], t(60)) as { reason?: string }).reason, 'unknown_result');
});

test('waits for a game in progress and voids only after the grace period', () => {
  assert.deepEqual(decideNextGame(market, [], t(45)), { status: 'pending', reason: 'waiting_for_game' });
  assert.deepEqual(decideNextGame(market, [], new Date(t(30).getTime() + RESULT_GRACE_MS - 1)), { status: 'pending', reason: 'waiting_for_game' });
  assert.deepEqual(decideNextGame(market, [], new Date(t(30).getTime() + RESULT_GRACE_MS)), { status: 'void', reason: 'result_missing' });
  assert.equal((decideNextGame(market, [game({ at: 31 })], t(70)) as { reason?: string }).reason, 'no_game');
});

test('MCP client initializes a session, sends client_app and retries an expired session once', async () => {
  const text = await fixture();
  const calls: Array<{ session: string | null; body: { method: string; params?: { arguments?: Record<string, unknown> } } }> = [];
  let sessions = 0, expireNext = true;
  const transport = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const session = (init.headers as Record<string, string>)['mcp-session-id'] ?? null;
    calls.push({ session, body });
    if (body.method === 'initialize') return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }), { headers: { 'content-type': 'application/json', 'mcp-session-id': `s${++sessions}` } });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (expireNext) { expireNext = false; return new Response('gone', { status: 404 }); }
    const payload = JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text }] } });
    return new Response(`event: message\ndata: ${payload}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const matches = await new OpggMcpClient({ transport, clientApp: 'test/1' }).recentMatches(faker, 'KR', 5);
  assert.equal(matches.length, 5);
  const toolCalls = calls.filter(c => c.body.method === 'tools/call');
  assert.deepEqual(toolCalls.map(c => c.session), ['s1', 's2']);
  assert.equal(toolCalls[1].body.params?.arguments?.client_app, 'test/1');
  assert.equal(toolCalls[1].body.params?.arguments?.region, 'KR');
});
