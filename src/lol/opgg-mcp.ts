/**
 * Minimal client for OP.GG's public MCP server (https://mcp-api.op.gg/mcp).
 *
 * Provisional data source for League of Legends results: OP.GG gets its data from
 * Riot, so this integration depends on OP.GG continuing to allow the access. Keep
 * every caller tolerant of outages and fall back to manual resolution.
 */

export const OPGG_MCP_URL = 'https://mcp-api.op.gg/mcp';
const PROTOCOL_VERSION = '2025-06-18';

export type LolRegion = 'NA' | 'EUW' | 'EUNE' | 'KR' | 'BR' | 'LAN' | 'LAS' | 'OCE' | 'JP' | 'TR' | 'RU' | 'PH' | 'SG' | 'TH' | 'TW' | 'VN' | 'ME';
export const LOL_REGIONS: readonly LolRegion[] = ['NA', 'EUW', 'EUNE', 'KR', 'BR', 'LAN', 'LAS', 'OCE', 'JP', 'TR', 'RU', 'PH', 'SG', 'TH', 'TW', 'VN', 'ME'];

export type RiotId = { gameName: string; tagLine: string };

export type LolMatch = {
  id: string;
  /** OP.GG's `created_at` is when the game ended (verified against consecutive games). */
  endedAt: Date;
  /** Derived as `endedAt - lengthSeconds`. */
  startedAt: Date;
  lengthSeconds: number;
  /** OP.GG queue label: SOLORANKED, FLEXRANKED, NORMAL, ARAM, ARENA, ... */
  gameType: string;
  /** Result for the tracked player: WIN, LOSE, or another OP.GG label (e.g. a remake). */
  result: string;
  champion: string;
  kills: number;
  deaths: number;
  assists: number;
};

export type LolProfile = {
  riotId: string;
  region: LolRegion;
  level: number | null;
  iconUrl: string | null;
  /** Current ranks by queue, e.g. { SOLORANKED: 'MASTER 1 · 637 LP' }. */
  ranks: Record<string, string>;
};

export function toProfile(parsed: OpggValue, region: LolRegion): LolProfile {
  const summoner = (parsed as { data?: { summoner?: Record<string, unknown> } })?.data?.summoner;
  if (!summoner || typeof summoner.game_name !== 'string' || typeof summoner.tagline !== 'string') throw new Error('OP.GG no devolvió el perfil.');
  const ranks: Record<string, string> = {};
  for (const stat of Array.isArray(summoner.league_stats) ? summoner.league_stats as Array<{ game_type?: unknown; tier_info?: { tier?: unknown; division?: unknown; lp?: unknown } }> : []) {
    const tier = stat.tier_info?.tier;
    if (typeof stat.game_type !== 'string' || typeof tier !== 'string') continue;
    const apex = ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier);
    ranks[stat.game_type] = `${tier}${!apex && stat.tier_info?.division ? ` ${stat.tier_info.division}` : ''}${typeof stat.tier_info?.lp === 'number' ? ` · ${stat.tier_info.lp} LP` : ''}`;
  }
  return {
    riotId: `${summoner.game_name}#${summoner.tagline}`, region,
    level: typeof summoner.level === 'number' ? summoner.level : null,
    iconUrl: typeof summoner.profile_image_url === 'string' ? summoner.profile_image_url : null,
    ranks,
  };
}

export function parseRiotId(input: string): RiotId {
  const match = /^\s*([^#]{3,16})#([^#\s]{2,5})\s*$/u.exec(input);
  if (!match) throw new Error('Riot ID inválido: usá el formato Nombre#TAG.');
  return { gameName: match[1].trim(), tagLine: match[2] };
}

// ---------------------------------------------------------------------------
// OP.GG compact output parser.
//
// Tools called with desired_output_fields answer with class declarations followed
// by a positional constructor expression, for example:
//   class Data: game_history
//   class GameHistory: id,created_at
//
//   Root(Data([GameHistory("abc","2026-12-01T10:00:00+09:00")]))
// ---------------------------------------------------------------------------

export type OpggValue = string | number | boolean | null | OpggValue[] | { [key: string]: OpggValue };

export function parseOpggCompact(text: string): OpggValue {
  // Empty results come back as plain JSON instead of the compact format.
  if (/^\s*[[{]/.test(text)) return JSON.parse(text) as OpggValue;
  const separator = text.indexOf('\n\n');
  if (separator < 0) throw new Error('Respuesta de OP.GG sin el formato esperado.');
  const classes = new Map<string, string[]>();
  for (const line of text.slice(0, separator).split('\n')) {
    const declaration = /^class (\w+): ?(.*)$/.exec(line.trim());
    if (!declaration) throw new Error(`Declaración de OP.GG inválida: ${line.slice(0, 80)}`);
    classes.set(declaration[1], declaration[2] ? declaration[2].split(',').map(field => field.trim()) : []);
  }
  const source = text.slice(separator + 2).trim();
  let position = 0;
  const fail = (message: string): never => { throw new Error(`${message} (posición ${position} de la respuesta de OP.GG)`); };
  const skipSpace = () => { while (/\s/.test(source[position] ?? '')) position++; };
  const list = (close: string): OpggValue[] => {
    const items: OpggValue[] = [];
    skipSpace();
    if (source[position] === close) { position++; return items; }
    for (;;) {
      items.push(value());
      skipSpace();
      const next = source[position++];
      if (next === close) return items;
      if (next !== ',') fail('Se esperaba una coma');
    }
  };
  const value = (): OpggValue => {
    skipSpace();
    const char = source[position];
    if (char === '"') {
      const start = position++;
      while (position < source.length && source[position] !== '"') position += source[position] === '\\' ? 2 : 1;
      if (position >= source.length) fail('Texto sin cerrar');
      position++;
      return JSON.parse(source.slice(start, position)) as string;
    }
    if (char === '[') { position++; return list(']'); }
    const number = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(source.slice(position));
    if (number) { position += number[0].length; return Number(number[0]); }
    const word = /^[A-Za-z_]\w*/.exec(source.slice(position));
    if (!word) return fail('Valor inesperado');
    position += word[0].length;
    if (word[0] === 'true' || word[0] === 'True') return true;
    if (word[0] === 'false' || word[0] === 'False') return false;
    if (word[0] === 'null' || word[0] === 'None') return null;
    const fields = classes.get(word[0]);
    if (!fields || source[position] !== '(') return fail(`Clase desconocida ${word[0]}`);
    position++;
    const args = list(')');
    if (args.length !== fields.length) fail(`La clase ${word[0]} esperaba ${fields.length} campos y recibió ${args.length}`);
    return Object.fromEntries(fields.map((field, index) => [field, args[index]]));
  };
  const result = value();
  skipSpace();
  if (position !== source.length) fail('Texto sobrante');
  return result;
}

// ---------------------------------------------------------------------------
// JSON-RPC over Streamable HTTP.
// ---------------------------------------------------------------------------

type JsonRpcResponse = { id?: number; result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean }; error?: { message?: string } };

export type OpggMcpOptions = {
  transport?: typeof fetch;
  url?: string;
  /** Sent as `client_app`, which OP.GG asks for to understand who uses the server. */
  clientApp?: string;
  timeoutMs?: number;
};

export class OpggMcpClient {
  private session: string | null = null;
  private nextId = 1;
  private readonly transport: typeof fetch;
  private readonly url: string;
  private readonly clientApp: string;
  private readonly timeoutMs: number;

  constructor(options: OpggMcpOptions = {}) {
    this.transport = options.transport ?? fetch;
    this.url = options.url ?? OPGG_MCP_URL;
    this.clientApp = options.clientApp ?? 'lol-match-resolver/0.1';
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  /** Recent matches for one player, newest first (OP.GG returns between 5 and 20). */
  async recentMatches(player: RiotId, region: LolRegion, limit = 10): Promise<LolMatch[]> {
    const parsed = await this.callTool('lol_list_summoner_matches', {
      game_name: player.gameName,
      tag_line: player.tagLine,
      region,
      limit: Math.min(20, Math.max(5, limit)),
      desired_output_fields: [
        'data.game_history[].{created_at,game_length_second,game_type,id}',
        'data.game_history[].participants[].summoner.{game_name,tagline}',
        'data.game_history[].participants[].stats.{kill,death,assist,result}',
        'data.game_history[].participants[].{champion_name}',
      ],
    });
    return toMatches(parsed, player);
  }

  /** Confirms a Riot ID exists and returns what the operator needs to recognize it. */
  async profile(player: RiotId, region: LolRegion): Promise<LolProfile> {
    let parsed: OpggValue;
    try {
      parsed = await this.callTool('lol_get_summoner_profile', {
        game_name: player.gameName, tag_line: player.tagLine, region,
        desired_output_fields: ['data.summoner.{game_name,tagline,level,profile_image_url}', 'data.summoner.league_stats[].{game_type}', 'data.summoner.league_stats[].tier_info.{tier,division,lp}'],
      });
    } catch (error) {
      if (/not found/i.test((error as Error).message)) throw new Error(`No encontramos ${player.gameName}#${player.tagLine} en ${region}.`, { cause: error });
      throw error;
    }
    return toProfile(parsed, region);
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<OpggValue> {
    for (let attempt = 0; ; attempt++) {
      if (!this.session) await this.initialize();
      const response = await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/call', params: { name, arguments: { ...args, client_app: this.clientApp } } });
      // An expired session is answered with 404; start a new one once.
      if ((response.status === 404 || response.status === 400) && attempt === 0) { this.session = null; continue; }
      const body = await readRpc(response);
      if (body.error) throw new Error(`OP.GG rechazó la consulta: ${body.error.message ?? 'error desconocido'}`);
      const text = body.result?.content?.find(item => item.type === 'text')?.text;
      if (body.result?.isError || typeof text !== 'string') throw new Error(`OP.GG no pudo responder: ${(text ?? 'sin detalle').slice(0, 300)}`);
      return parseOpggCompact(text);
    }
  }

  private async initialize() {
    const response = await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: this.clientApp, version: '0.1' } } });
    const body = await readRpc(response);
    const session = response.headers.get('mcp-session-id');
    if (body.error || !session) throw new Error('No pudimos iniciar la sesión con OP.GG.');
    this.session = session;
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  private post(payload: unknown) {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL_VERSION };
    if (this.session) headers['mcp-session-id'] = this.session;
    return this.transport(this.url, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(this.timeoutMs) });
  }
}

async function readRpc(response: Response): Promise<JsonRpcResponse> {
  if (!response.ok) throw new Error(`OP.GG respondió HTTP ${response.status}.`);
  const raw = await response.text();
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) return JSON.parse(raw) as JsonRpcResponse;
  // Streamable HTTP may answer with SSE; the last data event carries the response.
  const events = raw.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).filter(Boolean);
  if (!events.length) throw new Error('OP.GG respondió sin datos.');
  return JSON.parse(events[events.length - 1]) as JsonRpcResponse;
}

const sameName = (a: unknown, b: string) => typeof a === 'string' && a.normalize('NFKC').toLowerCase().replace(/\s+/g, '') === b.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export function toMatches(parsed: OpggValue, player: RiotId): LolMatch[] {
  // OP.GG answers a bare `[]` when it has no recent games for the player.
  if (Array.isArray(parsed) && parsed.length === 0) return [];
  const history = ((parsed as { data?: { game_history?: unknown } })?.data?.game_history);
  if (!Array.isArray(history)) throw new Error('OP.GG no devolvió historial de partidas.');
  return history.map(raw => {
    const game = raw as { id?: unknown; created_at?: unknown; game_length_second?: unknown; game_type?: unknown; participants?: unknown };
    const participants = Array.isArray(game.participants) ? game.participants as Array<{ summoner?: { game_name?: unknown; tagline?: unknown }; champion_name?: unknown; stats?: { kill?: unknown; death?: unknown; assist?: unknown; result?: unknown } }> : [];
    // The history tool only includes the requested player, but verify instead of trusting the order.
    const self = participants.find(p => sameName(p.summoner?.game_name, player.gameName) && sameName(p.summoner?.tagline, player.tagLine));
    const endedAt = typeof game.created_at === 'string' ? new Date(game.created_at) : new Date(NaN);
    if (typeof game.id !== 'string' || Number.isNaN(endedAt.getTime()) || typeof game.game_length_second !== 'number' || typeof game.game_type !== 'string')
      throw new Error('OP.GG devolvió una partida incompleta.');
    if (!self || typeof self.stats?.result !== 'string') throw new Error(`La partida ${game.id} no incluye al jugador ${player.gameName}#${player.tagLine}.`);
    if (![self.stats.kill,self.stats.death,self.stats.assist].every(value => typeof value === 'number' && Number.isInteger(value) && value >= 0))
      throw new Error(`La partida ${game.id} no incluye estadísticas completas.`);
    return {
      id: game.id,
      endedAt,
      startedAt: new Date(endedAt.getTime() - game.game_length_second * 1000),
      lengthSeconds: game.game_length_second,
      gameType: game.game_type,
      result: self.stats.result,
      champion: typeof self.champion_name === 'string' ? self.champion_name : '',
      kills: Number(self.stats.kill ?? 0),
      deaths: Number(self.stats.death ?? 0),
      assists: Number(self.stats.assist ?? 0),
    };
  }).sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime());
}
