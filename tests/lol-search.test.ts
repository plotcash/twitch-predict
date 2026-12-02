import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { flagLookalikes, lookalikeReason } from '../src/lol/lookalike.js';
import { OpggSummonerSearch, toSearchPage, type LolCandidate } from '../src/lol/opgg-search.js';
import { Lolpros, profileCandidates } from '../src/lol/lolpros.js';
import { ChampionVision, parseVisionAnswer, visionRequest } from '../src/lol/champion-vision.js';
import { LolMarkets, VERIFICATION_TTL_MS, type LolDeps } from '../src/lol/lol-markets.js';
import { parseLiveGamePayload, type LiveStatus } from '../src/lol/opgg-live.js';
import type { TwitchStreamInfo } from '../src/twitch-stream.js';

const fixture = async (name: string) => JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// ---------------------------------------------------------------------------
// Lookalikes
// ---------------------------------------------------------------------------

test('flags letters from other alphabets, invisible spaces and symbols, but not normal names', () => {
  assert.match(lookalikeReason('Kingen', 'ΚR1')!, /letra griega \(Κ\) en lugar de K/);
  assert.match(lookalikeReason('Thebausffs ', 'EUW')!, /espacio invisible/);
  assert.match(lookalikeReason('Dºublelift', '75918')!, /símbolo º/);
  assert.match(lookalikeReason('Кingen', 'KR1')!, /cirílica/);
  for (const [name, tag] of [['Kingen', 'KR1'], ['Hide on bush', 'KR1'], ['Faker', '구라티'], ['先爱自己', '继续努力吧'], ['Θεός', 'GR1'], ['Thebausffs', 'C00L']])
    assert.equal(lookalikeReason(name, tag), undefined, `${name}#${tag}`);
});

test('marks the weaker of two accounts that look the same (C00L vs COOL)', () => {
  const list = flagLookalikes([
    { riotId: 'Thebausffs#C00L', level: 106 }, { riotId: 'Thebausffs#COOL', level: 2205 }, { riotId: 'Thebausffs#BTC', level: 746 },
  ] as Array<{ riotId: string; level: number; lookalike?: string }>);
  assert.match(list[0].lookalike!, /Se parece a Thebausffs#COOL/);
  assert.equal(list[1].lookalike, undefined);
  assert.equal(list[2].lookalike, undefined);
});

// ---------------------------------------------------------------------------
// OP.GG search and lolpros (real responses saved on 2026-12-02)
// ---------------------------------------------------------------------------

test('reads a real OP.GG name search: ranks, pro links, pages and impostors', async () => {
  const page = toSearchPage(await fixture('opgg-search-kingen-kr.json'), 'KR');
  assert.equal(page.total, 33);
  assert.equal(page.lastPage, 4);
  const [real, greek] = page.candidates;
  assert.deepEqual({ riotId: real.riotId, level: real.level, rank: real.rank, pro: real.proNickname, lookalike: real.lookalike }, { riotId: 'Kingen#KR1', level: 1118, rank: 'GRANDMASTER · 1902 LP', pro: 'Kingen', lookalike: undefined });
  assert.equal(greek.riotId, 'Kingen#ΚR1');
  assert.match(greek.lookalike!, /griega/);
  assert.equal(page.candidates.find(c => c.riotId === 'Kingen#0114')?.rank, 'EMERALD 4 · 49 LP');

  const bausffs = toSearchPage(await fixture('opgg-search-thebausffs-euw.json'), 'EUW').candidates;
  assert.match(bausffs.find(c => c.riotId.startsWith('Thebausffs '))!.lookalike!, /espacio invisible/);
  assert.match(bausffs.find(c => c.riotId === 'Thebausffs#C00L')!.lookalike!, /Thebausffs#COOL/);
});

test('the search client sends the name without tag, caches, and explains errors', async () => {
  const urls: string[] = [];
  const body = await fixture('opgg-search-kingen-kr.json');
  const search = new OpggSummonerSearch(async url => { urls.push(String(url)); return json(body); });
  await search.accounts(' Kingen ', 'KR');
  await search.accounts('kingen', 'KR');
  assert.equal(urls.length, 1, 'cached');
  assert.match(urls[0], /\/api\/v3\/kr\/summoners\?riot_id=Kingen&hl=en_US&page=1$/);
  await assert.rejects(search.accounts('Kingen#KR1', 'KR'), /sin el #tag/);
  await assert.rejects(new OpggSummonerSearch(async () => json({}, 503)).accounts('x', 'KR'), /HTTP 503/);
  await assert.rejects(new OpggSummonerSearch(async () => { throw new Error('offline'); }).accounts('x', 'KR'), /no respondió/);
});

test('lolpros finds the accounts of the player whose Twitch channel matches', async () => {
  const [search, profile] = [await fixture('lolpros-search-agurin.json'), await fixture('lolpros-profile-agurin.json')];
  const calls: string[] = [];
  const lolpros = new Lolpros(async url => {
    const path = String(url).replace('https://api.lolpros.gg/es/', ''); calls.push(path);
    if (path.startsWith('search')) return json(search);
    if (path === 'profiles/agurin') return json(profile);
    return json({ ...profile, social_media: { twitch: 'someone_else' } });
  });
  const accounts = await lolpros.accountsForTwitch('@Agurin');
  assert.equal(accounts[0].riotId, 'EMPEROR AGURIN#ROYAL');
  assert.equal(accounts[0].region, 'EUW');
  assert.equal(accounts[0].rank, 'DIAMOND 1 · 75 LP');
  assert.ok(accounts.every(a => a.source === 'lolpros' && a.proNickname === 'Agurin'));
  assert.deepEqual(calls, ['search?query=agurin', 'profiles/agurin']);
  assert.deepEqual(await new Lolpros(async () => json([], 200)).accountsForTwitch('nobody'), []);
  assert.deepEqual(profileCandidates({ league_player: { accounts: [{ server: 'XX', gamename: 'a', tagline: 'b' }] } }), [], 'unknown servers are skipped');
});

// ---------------------------------------------------------------------------
// Live verification and linking (design Q4, Q6)
// ---------------------------------------------------------------------------

const live = (champion: string, gameName = 'Kingen', tagLine = 'KR1'): LiveStatus => ({
  inGame: true, fetchedAt: new Date(), game: { id: 'G1', startedAt: new Date(), gameType: 'SOLORANKED', map: 'SUMMONERS_RIFT', participants: [{ gameName, tagLine, champion, team: 'BLUE', championImageUrl: 'https://opgg-static.akamaized.net/x.png' }] },
});
const lolStream: TwitchStreamInfo = { login: 'kingen', live: true, gameId: '21779', gameName: 'League of Legends', title: 'ranked', previewImageUrl: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_kingen-1280x720.jpg' };

async function harness(over: Partial<LolDeps> & { status?: Record<string, LiveStatus | Error> } = {}) {
  const dir = await mkdtemp(`${tmpdir()}/lol-verify-`);
  let now = Date.now();
  const visionCalls: string[][] = [];
  const deps: LolDeps = {
    live: { status: async player => { const s = over.status?.[`${player.gameName}#${player.tagLine}`] ?? { inGame: false, fetchedAt: new Date() }; if (s instanceof Error) throw s; return s; } },
    history: { recentMatches: async () => [] },
    search: { accounts: async (name, region) => ({ candidates: [{ riotId: `${name}#KR1`, region, level: 900, source: 'opgg' }, { riotId: `${name}#ΚR1`, region, level: 70, source: 'opgg', lookalike: 'griega' }] as LolCandidate[], page: 1, lastPage: 1, total: 2 }) },
    lolpros: { accountsForTwitch: async () => [{ riotId: 'Kingen#KR1', region: 'KR', level: null, source: 'lolpros', proNickname: 'Kingen' }] },
    stream: { info: async () => lolStream, preview: async () => ({ dataUrl: 'data:image/jpeg;base64,AAAA', ageSeconds: 120 }) },
    vision: { check: async (_image, champions) => { visionCalls.push(champions); return { ownGame: { value: true, probability: 0.9 }, champion: { value: champions[0], probability: 0.8 }, match: true }; } },
    verificationSecret: 'secret',
    publish: async () => undefined,
    now: () => now,
    ...over,
  };
  const lol = new LolMarkets(dir, deps); await lol.load();
  return { lol, visionCalls, advance: (ms: number) => { now += ms; }, done: () => rm(dir, { recursive: true }) };
}

test('search puts lolpros first, merges duplicates, sorts impostors last and shows other channels', async () => {
  const h = await harness();
  try {
    await h.lol.saveLink({ channel: 'other', accounts: [{ riotId: 'Kingen#ΚR1', region: 'KR', verification: (await h.lol.verify({ channel: 'other', accounts: [{ riotId: 'Kingen#ΚR1', region: 'KR' }] })).accounts[0].verification }] }).catch(() => undefined);
    const result = await h.lol.search({ channel: 'kingen', name: 'Kingen', region: 'kr' });
    assert.deepEqual(result.candidates.map(c => c.riotId), ['Kingen#KR1', 'Kingen#ΚR1']);
    assert.equal(result.candidates[0].source, 'lolpros');
    assert.equal(result.candidates[0].level, 900, 'OP.GG level merged into the lolpros entry');
    await assert.rejects(h.lol.search({ name: '', region: 'KR' }), /nombre o elegí el canal|inválidos|Escribí/);
  } finally { await h.done(); }
});

test('verify needs the channel live in LoL and the account in a game; the token links it once', async () => {
  const h = await harness({ status: { 'Kingen#KR1': live('Ahri') } });
  try {
    const result = await h.lol.verify({ channel: 'Kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR' }, { riotId: 'Other#KR1', region: 'KR' }] });
    const [ok, off] = result.accounts;
    assert.equal(ok.verified, true);
    assert.equal(ok.game?.champion, 'Ahri');
    assert.equal(off.verified, false);
    assert.match(off.reason, /No está en partida/);
    assert.deepEqual(h.visionCalls, [['Ahri']], 'the AI only chooses among in-game champions');
    assert.equal(result.hint?.match, true);
    assert.equal(result.preview?.ageSeconds, 120);

    await assert.rejects(h.lol.saveLink({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR' }] }), /Verificá Kingen#KR1 en vivo/);
    await assert.rejects(h.lol.saveLink({ channel: 'kingen', accounts: [{ riotId: 'Other#KR1', region: 'KR', verification: ok.verification }] }), /Verificá Other#KR1/, 'a token is bound to its account');
    await assert.rejects(h.lol.saveLink({ channel: 'someone', accounts: [{ riotId: 'Kingen#KR1', region: 'KR', verification: ok.verification }] }), /Verificá/, 'and to its channel');
    const tampered = ok.verification!.replace(/.$/, c => c === 'A' ? 'B' : 'A');
    await assert.rejects(h.lol.saveLink({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR', verification: tampered }] }), /Verificá/);

    const saved = await h.lol.saveLink({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR', verification: ok.verification }] });
    assert.deepEqual({ gameId: saved.accounts[0].verified?.gameId, champion: saved.accounts[0].verified?.champion }, { gameId: 'G1', champion: 'Ahri' });
    // Saving again (e.g. toggling settings) keeps the account without a new token.
    await h.lol.saveLink({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR' }] });
  } finally { await h.done(); }
});

test('tokens expire, and nothing verifies while the channel is offline or in another category', async () => {
  const h = await harness({ status: { 'Kingen#KR1': live('Ahri') } });
  try {
    const { accounts: [ok] } = await h.lol.verify({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR' }] });
    h.advance(VERIFICATION_TTL_MS + 1);
    await assert.rejects(h.lol.saveLink({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR', verification: ok.verification }] }), /venció/);
  } finally { await h.done(); }
  for (const [stream, reason] of [[{ login: 'kingen', live: false }, /no está en vivo/], [{ ...lolStream, gameId: '509658', gameName: 'Just Chatting' }, /no está transmitiendo League of Legends/]] as const) {
    const off = await harness({ status: { 'Kingen#KR1': live('Ahri') }, stream: { info: async () => stream, preview: async () => ({ dataUrl: 'data:,' }) } });
    try {
      const { accounts: [a] } = await off.lol.verify({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR' }] });
      assert.equal(a.verified, false);
      assert.equal(a.inGame, true);
      assert.match(a.reason, reason);
      assert.equal(a.verification, undefined);
    } finally { await off.done(); }
  }
});

test('an OP.GG error or a failing AI never blocks verification, it only removes the hint', async () => {
  const h = await harness({ status: { 'Kingen#KR1': live('Ahri'), 'Broken#KR1': new Error('timeout') }, vision: { check: async () => { throw new Error('HTTP 500'); } } });
  try {
    const result = await h.lol.verify({ channel: 'kingen', accounts: [{ riotId: 'Kingen#KR1', region: 'KR' }, { riotId: 'Broken#KR1', region: 'KR' }] });
    assert.equal(result.accounts[0].verified, true);
    assert.match(result.accounts[1].reason, /OP.GG: timeout/);
    assert.deepEqual(result.hint, { error: 'HTTP 500' });
  } finally { await h.done(); }
});

test('legacy links without verification keep loading and working', async () => {
  const h = await harness({ verificationSecret: undefined });
  try {
    await h.lol.saveLink({ channel: 'old', accounts: [{ riotId: 'Meph#LAS', region: 'LAS' }] });
    assert.equal(h.lol.links()[0].accounts[0].verified, undefined);
  } finally { await h.done(); }
});

test('the live page exposes each player champion id and icon', async () => {
  const text = await readFile(new URL('./fixtures/opgg-live-ingame.rsc', import.meta.url), 'utf8');
  const status = parseLiveGamePayload(text, { gameName: 'TOPKING', tagLine: 'asd' });
  assert.ok(status.inGame);
  if (!status.inGame) return;
  const me = status.game.participants.find(p => p.gameName === 'TOPKING')!;
  assert.equal(me.champion, 'Lee Sin');
  assert.equal(typeof me.championId, 'number');
  assert.match(me.championImageUrl!, /^https:\/\/opgg-static\.akamaized\.net\/.+\.png$/);
});

// ---------------------------------------------------------------------------
// Champion hint (OpenCode Go decision model, design Q8)
// ---------------------------------------------------------------------------

test('the AI request offers only the in-game champions plus none, with both questions', () => {
  const body = visionRequest('gemini-decision-1', 'data:image/jpeg;base64,AAAA', ["Kai'Sa", 'Dr. Mundo']);
  assert.equal(body.model, 'gemini-decision-1');
  assert.deepEqual(Object.keys(body.questions), ['own_game', 'champion']);
  assert.equal(body.questions.own_game.type, 'noul');
  assert.deepEqual(body.questions.champion.criteria, { c0: "El jugador controla a Kai'Sa", c1: 'El jugador controla a Dr. Mundo', none: 'No se ve un HUD de jugador o el campeón no es ninguno de estos' });
  assert.deepEqual(body.state[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } });
});

test('a hint matches only for an own game with a confident candidate champion', () => {
  const champs = ['Ahri', 'Vex'];
  assert.deepEqual(parseVisionAnswer({ own_game: { value: true, probability: 0.94 }, champion: { value: 'c0', probability: 0.91 } }, champs, 0.6),
    { ownGame: { value: true, probability: 0.94 }, champion: { value: 'Ahri', probability: 0.91 }, match: true });
  assert.equal(parseVisionAnswer({ answers: { own_game: { value: false, probability: 0.9 }, champion: { value: 'c1', probability: 0.9 } } }, champs, 0.6).match, false, 'spectating');
  assert.equal(parseVisionAnswer({ own_game: { value: true }, champion: { value: 'c1', probability: 0.4 } }, champs, 0.6).match, false, 'low probability');
  assert.equal(parseVisionAnswer({ own_game: true, champion: 'none' }, champs, 0.6).champion?.value, 'none');
  assert.equal(parseVisionAnswer({ own_game: true, champion: { value: 'c9', probability: 1 } }, champs, 0.6).champion?.value, 'none', 'unknown ids are none');
  assert.throws(() => parseVisionAnswer({}, champs, 0.6), /no devolvió/);
  // Real gemini-decision-1 answer for a Volibear game (thebausffs, 2026-12-02).
  const real = { model: 'gemini-decision-1', answers: { own_game: { type: 'noul', noul: 0.7106714528748964, confidence: 0.7106714528748964 }, champion: { type: 'choice', choice: 'c0', probabilities: { c0: 0.6428963533868111, c1: 0.01983020931268235, none: 0.3118262381729961, c2: 0.025447199127510495 }, confidence: 0.6428963533868111 } } };
  assert.deepEqual(parseVisionAnswer(real, ['Volibear', 'Ahri', 'Jinx'], 0.6), { ownGame: { value: true, probability: 0.7106714528748964 }, champion: { value: 'Volibear', probability: 0.6428963533868111 }, match: true });
  assert.deepEqual(parseVisionAnswer({ answers: { own_game: { type: 'noul', noul: 0.2 } } }, champs, 0.6).ownGame, { value: false, probability: 0.8 });
});

test('the AI client posts to OpenCode Go with the key and turns failures into a missing hint', async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const vision = new ChampionVision({ apiKey: 'k', transport: async (url, init) => { seen = { url: String(url), init: init! }; return json({ own_game: { value: true, probability: 0.9 }, champion: { value: 'c0', probability: 0.9 } }); } });
  const hint = await vision.check('data:image/jpeg;base64,AAAA', ['Ahri']);
  assert.equal(hint.match, true);
  assert.equal(hint.model, 'gemini-decision-1');
  assert.equal(seen!.url, 'https://opencode.ai/inference/go/systemone/v1/systemone');
  assert.equal((seen!.init.headers as Record<string, string>).authorization, 'Bearer k');
  assert.match((await new ChampionVision({ apiKey: 'k', transport: async () => new Response('quota', { status: 429 }) }).check('d', ['Ahri'])).error!, /HTTP 429: quota/);
  assert.match((await new ChampionVision({ apiKey: 'k', transport: async () => { throw new Error('x'); } }).check('d', ['Ahri'])).error!, /no respondió/);
});
