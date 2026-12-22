import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { DEFAULT_OPGG_LIVE_TIMEOUT_MS, OpggLiveGame, OpggLiveUnavailableError, opggLiveTimeoutMs, parseLiveGamePayload } from '../src/lol/opgg-live.js';

const player = { gameName: 'Jankos', tagLine: 'EUW' };
const rscHtml = (initialResult: object) => `<script>self.__next_f.push([1,${JSON.stringify(JSON.stringify({ initialResult }))}])</script>`;
const idleHtml = () => rscHtml({ data: '$undefined', fetchedAt: Date.now() });
const playingHtml = () => rscHtml({
  fetchedAt: Date.now(),
  data: {
    game_id: 'live-1',
    created_at: new Date().toISOString(),
    game_map: 'Mapa',
    game_type: { game_type: 'SOLORANKED' },
    teamsData: { blue: { participants: [{ game_name: 'Jankos', tagline: 'EUW', champion_name: 'Viego', team_key: 'blue' }] } },
  },
});
const htmlResponse = (body = idleHtml()) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });

test('healthy OP.GG answers with one request and parses live games', async () => {
  const urls: string[] = [];
  let calls = 0;
  const live = new OpggLiveGame(async (url, init) => {
    calls++;
    urls.push(String(url));
    assert.ok(init?.signal);
    assert.match(String((init?.headers as Record<string, string>)['user-agent']), /^Mozilla\//);
    return htmlResponse(calls === 1 ? idleHtml() : playingHtml());
  });
  const idle = await live.status(player, 'EUW');
  assert.equal(idle.inGame, false);
  assert.equal(calls, 1);
  assert.match(urls[0], /op\.gg\/lol\/summoners\/euw\/Jankos-EUW\/ingame$/);
  const playing = await live.status(player, 'EUW');
  assert.equal(playing.inGame, true);
  if (playing.inGame) assert.equal(playing.game.id, 'live-1');
  assert.equal(calls, 2);
});

test('OPGG_LIVE_TIMEOUT_MS defaults to 9 s, accepts an override and aborts after it', async () => {
  assert.equal(DEFAULT_OPGG_LIVE_TIMEOUT_MS, 9_000);
  assert.equal(opggLiveTimeoutMs({}), 9_000);
  assert.equal(opggLiveTimeoutMs({ OPGG_LIVE_TIMEOUT_MS: '4000' }), 4_000);
  assert.equal(opggLiveTimeoutMs({ OPGG_LIVE_TIMEOUT_MS: ' 2500 ' }), 2_500);
  for (const bad of ['0', '-1', 'abc', '1.5', '', '99', '120001']) assert.equal(opggLiveTimeoutMs({ OPGG_LIVE_TIMEOUT_MS: bad }), 9_000, bad);
  const previous = process.env.OPGG_LIVE_TIMEOUT_MS;
  process.env.OPGG_LIVE_TIMEOUT_MS = '100';
  try {
    let aborted: unknown;
    const live = new OpggLiveGame((_, init) => new Promise<Response>((_, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => { aborted = signal.reason; reject(signal.reason); });
    }), { retryDelayMs: 0, sleep: async () => {} });
    await assert.rejects(live.status(player, 'EUW'), (error: { name?: string }) => error.name === 'TimeoutError');
    assert.equal((aborted as { name?: string })?.name, 'TimeoutError');
  } finally {
    if (previous === undefined) delete process.env.OPGG_LIVE_TIMEOUT_MS;
    else process.env.OPGG_LIVE_TIMEOUT_MS = previous;
  }
});

test('retries once with jitter after a transient failure and reports the last error', async () => {
  let calls = 0;
  const delays: number[] = [];
  const live = new OpggLiveGame(async () => {
    if (++calls === 1) throw new Error('network reset');
    return htmlResponse();
  }, { retryDelayMs: 100, random: () => 1, sleep: async ms => { delays.push(ms); } });
  const status = await live.status(player, 'EUW');
  assert.equal(status.inGame, false);
  assert.equal(calls, 2);
  assert.deepEqual(delays, [150]);
  const otherDelays: number[] = [];
  let downCalls = 0;
  const down = new OpggLiveGame(async () => {
    downCalls++;
    throw new Error('network reset');
  }, { retryDelayMs: 100, random: () => 0, sleep: async ms => { otherDelays.push(ms); } });
  await assert.rejects(down.status(player, 'EUW'), /network reset/);
  assert.equal(downCalls, 2);
  assert.deepEqual(otherDelays, [50]);
});

test('does not retry client errors or count them as upstream failures', async () => {
  let calls = 0;
  const live = new OpggLiveGame(async () => {
    calls++;
    return calls === 1 ? new Response('missing', { status: 404 }) : htmlResponse();
  }, { failureThreshold: 1, retryDelayMs: 0, sleep: async () => {} });
  await assert.rejects(live.status(player, 'EUW'), /OP\.GG respondió HTTP 404/);
  assert.equal(calls, 1);
  assert.equal((await live.status(player, 'EUW')).inGame, false);
  assert.equal(calls, 2);
});

test('opens the breaker after repeated failures, fails fast, and recovers through a half-open probe', async () => {
  let now = 1_000;
  let calls = 0;
  let healthy = false;
  const live = new OpggLiveGame(async () => {
    calls++;
    if (!healthy) throw new Error('opgg timeout');
    return htmlResponse();
  }, { failureThreshold: 3, cooldownMs: 30_000, retryDelayMs: 100, now: () => now, random: () => 0.5, sleep: async () => {} });

  await assert.rejects(live.status(player, 'EUW'), /opgg timeout/);
  assert.equal(calls, 2, 'both attempts of the first request failed');
  await assert.rejects(live.status(player, 'EUW'), /opgg timeout/);
  assert.equal(calls, 3, 'the third failure opens the breaker and skips the retry');

  await assert.rejects(live.status(player, 'EUW'), /pausa/);
  assert.equal(calls, 3, 'an open breaker never reaches OP.GG');
  now += 29_999;
  await assert.rejects(live.status(player, 'EUW'), /pausa/);
  assert.equal(calls, 3);

  now += 1;
  await assert.rejects(live.status(player, 'EUW'), /opgg timeout/);
  assert.equal(calls, 4, 'the half-open probe makes a single attempt');
  await assert.rejects(live.status(player, 'EUW'), /pausa/);
  assert.equal(calls, 4, 'a failed probe reopens the breaker for another cooldown');

  now += 30_000;
  healthy = true;
  assert.equal((await live.status(player, 'EUW')).inGame, false);
  assert.equal(calls, 5);
  assert.equal((await live.status(player, 'EUW')).inGame, false);
  assert.equal(calls, 6, 'a successful probe closes the breaker');
});

test('parses not-in-game, complete and unavailable payload shapes', () => {
  const payload = (initialResult: object) => JSON.stringify({ initialResult });
  const idle = parseLiveGamePayload(payload({ data: '$undefined', fetchedAt: 1_000 }), player);
  assert.equal(idle.inGame, false);
  assert.equal(idle.fetchedAt.getTime(), 1_000);
  const playing = parseLiveGamePayload(payload({
    fetchedAt: 1_000,
    data: {
      game_id: 'live-1',
      created_at: new Date(1_000).toISOString(),
      game_map: 'Mapa',
      game_type: { game_type: 'SOLORANKED' },
      teamsData: { blue: { participants: [{ game_name: 'Jankos', tagline: 'EUW', champion_name: 'Viego', team_key: 'blue' }] } },
    },
  }), player);
  assert.equal(playing.inGame, true);
  if (playing.inGame) {
    assert.equal(playing.game.id, 'live-1');
    assert.equal(playing.game.gameType, 'SOLORANKED');
    assert.equal(playing.game.participants[0].champion, 'Viego');
  }
  assert.throws(() => parseLiveGamePayload(payload({ data: { unavailable: true }, fetchedAt: 1_000 }), player), OpggLiveUnavailableError);
});

test('an unavailable payload is unknown, does not retry and never opens the breaker', async () => {
  let unavailable = true, calls = 0;
  const live = new OpggLiveGame(async () => {
    calls++;
    return htmlResponse(unavailable ? rscHtml({ data: { unavailable: true }, fetchedAt: Date.now() }) : idleHtml());
  }, { failureThreshold: 1, cooldownMs: 30_000, retryDelayMs: 0, sleep: async () => {} });
  for (let i = 0; i < 3; i++) await assert.rejects(live.status(player, 'EUW'), OpggLiveUnavailableError);
  assert.equal(calls, 3, 'one request per tick, no retry');
  unavailable = false;
  assert.equal((await live.status(player, 'EUW')).inGame, false);
  assert.equal(calls, 4, 'the breaker stayed closed');
});

test('an unavailable half-open probe closes the breaker', async () => {
  let now = 1_000, calls = 0;
  let mode: 'down' | 'unavailable' | 'healthy' = 'down';
  const live = new OpggLiveGame(async () => {
    calls++;
    if (mode === 'down') throw new Error('opgg timeout');
    if (mode === 'unavailable') return htmlResponse(rscHtml({ data: { unavailable: true }, fetchedAt: Date.now() }));
    return htmlResponse();
  }, { failureThreshold: 2, cooldownMs: 30_000, retryDelayMs: 0, now: () => now, sleep: async () => {} });
  await assert.rejects(live.status(player, 'EUW'), /opgg timeout/);
  assert.equal(calls, 2);
  await assert.rejects(live.status(player, 'EUW'), /pausa/);
  now += 30_000;
  mode = 'unavailable';
  await assert.rejects(live.status(player, 'EUW'), OpggLiveUnavailableError);
  assert.equal(calls, 3);
  mode = 'healthy';
  assert.equal((await live.status(player, 'EUW')).inGame, false);
  assert.equal(calls, 4, 'an unavailable probe does not keep the breaker open');
});

test('a 4xx half-open probe closes the breaker instead of reopening it', async () => {
  let now = 1_000;
  let calls = 0;
  let mode: 'down' | 'missing' | 'healthy' = 'down';
  const live = new OpggLiveGame(async () => {
    calls++;
    if (mode === 'down') throw new Error('opgg timeout');
    if (mode === 'missing') return new Response('missing', { status: 404 });
    return htmlResponse();
  }, { failureThreshold: 2, cooldownMs: 30_000, retryDelayMs: 0, now: () => now, sleep: async () => {} });
  await assert.rejects(live.status(player, 'EUW'), /opgg timeout/);
  assert.equal(calls, 2);
  await assert.rejects(live.status(player, 'EUW'), /pausa/);
  assert.equal(calls, 2);
  now += 30_000;
  mode = 'missing';
  await assert.rejects(live.status(player, 'EUW'), /OP\.GG respondió HTTP 404/);
  assert.equal(calls, 3, 'the probe makes a single attempt and is not retried');
  mode = 'healthy';
  assert.equal((await live.status(player, 'EUW')).inGame, false);
  assert.equal(calls, 4, 'a 404 probe does not keep the breaker open');
});
