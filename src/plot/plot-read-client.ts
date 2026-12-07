import type {Asset,MarketIncentive} from '../markets/provider.js';
/** The game that decided an automatic LoL market. */
export type PlotMatch = { url: string; champion: string; result: string; kills: number; deaths: number; assists: number; startedAt: string };
/** Public Twitch projection. Chain fields are deliberately nullable until reconciled. */
export type PlotReadMarket = {
  id: string; broadcasterId: string; broadcasterLogin: string | null; broadcasterName: string | null; predictionId: string; marketIdentity: string; title: string | null;
  /** Twitch category when the market was created. Both are empty when it is unknown. */
  gameId?: string | null; gameName?: string | null;
  options: { id: string; label: string | null; optionIndex: number | null; stake: string | null }[];
  twitchStatus: 'open' | 'locked' | 'resolved' | 'canceled';
  treasuryBps: number | null; streamerBps: number | null; winnerId: string | null; chainStatus: 'open' | 'locked' | 'resolved' | 'canceled' | null; streamerFee: string | null; treasuryFee: string | null;
  closesAt: string; timeoutAt: string; match?: PlotMatch | null;
  /** Who runs the market; absent means the default (PLOT) provider. */
  providerId?: string; asset?: Asset | null; venue?: PlotVenue | null;
  /** Bounties the venue reports; null or absent shows none. */
  incentives?: PlotIncentives | null;
};
/** `canAdd`: the provider takes bounties and the market has a backable option, `backedOutcomeId`. Amounts in base units of the market asset. */
export type PlotIncentives = { canAdd: boolean; backedOutcomeId: string | null; options: MarketIncentive[] };
/** An external venue (Byte) with its own bet limits, in base units of the market asset. */
export type PlotVenue = { by: string; account: string; minBet: string; maxBet: string; maxPool: string };
/** Without ids, or with an empty list, the public feed; with ids, only those markets (`broadcaster:prediction`). */
export interface PlotReadPort { markets(ids?: readonly string[]): Promise<PlotReadMarket[]> }
type Fetcher = (url: string, init: RequestInit) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const amount = (v: unknown) => typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v) && BigInt(v) <= 18446744073709551615n;
const bps = (v: unknown) => v === null || (Number.isInteger(v) && Number(v)>=0 && Number(v)<=10000);
const nullableText = (v: unknown) => v === null || typeof v === 'string';
const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const count = (v: unknown) => Number.isInteger(v) && Number(v) >= 0;
const optional = (v: unknown) => v === undefined || v === null;
function parseAsset(v: unknown): Asset | null {
  return record(v) && text(v.id) && text(v.symbol) && Number.isInteger(v.decimals) && Number(v.decimals) >= 0 && Number(v.decimals) <= 18 ? { id: v.id as string, symbol: v.symbol as string, decimals: Number(v.decimals) } : null;
}
/** Anything unexpected leaves the market without a venue, so it is not bettable. */
function parseVenue(v: unknown): PlotVenue | null {
  return record(v) && text(v.by) && typeof v.account === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v.account) && [v.minBet, v.maxBet, v.maxPool].every(amount) ? { by: v.by as string, account: v.account, minBet: v.minBet as string, maxBet: v.maxBet as string, maxPool: v.maxPool as string } : null;
}
/** Extra information only: anything unexpected hides the link instead of hiding the market. */
function parseMatch(v: unknown): PlotMatch | null {
  return record(v) && typeof v.url === 'string' && v.url.startsWith('https://op.gg/lol/') && [v.champion, v.result, v.startedAt].every(x => typeof x === 'string') && [v.kills, v.deaths, v.assists].every(count) ? v as PlotMatch : null;
}
/** Extra information only: anything unexpected hides the bounty, never the market. */
function parseIncentives(v: unknown, optionIds: string[]): PlotIncentives | null {
  if (!record(v) || typeof v.canAdd !== 'boolean' || !(v.backedOutcomeId === null || (typeof v.backedOutcomeId === 'string' && optionIds.includes(v.backedOutcomeId))) || !Array.isArray(v.options)) return null;
  const seen = new Set<string>(), options: MarketIncentive[] = [];
  for (const o of v.options) {
    if (!record(o) || typeof o.outcomeId !== 'string' || !optionIds.includes(o.outcomeId) || seen.has(o.outcomeId) || !amount(o.amount) || !(o.backers === null || count(o.backers))) return null;
    seen.add(o.outcomeId); options.push({ outcomeId: o.outcomeId, amount: o.amount as string, backers: o.backers as number | null });
  }
  return { canAdd: v.canAdd, backedOutcomeId: v.backedOutcomeId as string | null, options };
}
export function parsePlotMarkets(body: unknown): PlotReadMarket[] {
  if (!record(body) || !Array.isArray(body.markets)) throw new Error('Invalid PLOT markets response.');
  return body.markets.map((value: unknown) => {
    if (!record(value) || !(optional(value.providerId) || (typeof value.providerId === 'string' && value.providerId.length >= 1 && value.providerId.length <= 64)) || typeof value.id !== 'string' || typeof value.broadcasterId !== 'string' || !(value.broadcasterLogin === undefined || value.broadcasterLogin === null || (typeof value.broadcasterLogin === 'string' && /^[a-z0-9_]{1,40}$/.test(value.broadcasterLogin))) || !(value.broadcasterName === undefined || nullableText(value.broadcasterName)) || typeof value.predictionId !== 'string' || typeof value.marketIdentity !== 'string' || !/^[0-9a-f]{64}$/.test(value.marketIdentity) || !nullableText(value.title) || !bps(value.treasuryBps) || !bps(value.streamerBps) || (value.treasuryBps !== null && value.streamerBps !== null && Number(value.treasuryBps)+Number(value.streamerBps)>10000) || !nullableText(value.winnerId) || !['open', 'locked', 'resolved', 'canceled'].includes(String(value.twitchStatus)) || !(value.chainStatus === null || ['open','locked','resolved','canceled'].includes(String(value.chainStatus))) || !(value.streamerFee === null || amount(value.streamerFee)) || !(value.treasuryFee === null || amount(value.treasuryFee)) || typeof value.closesAt !== 'string' || typeof value.timeoutAt !== 'string' || !Array.isArray(value.options) || value.options.length < 2 || value.options.length > 6 || !value.options.every((o: unknown) => record(o) && typeof o.id === 'string' && nullableText(o.label) && (o.optionIndex === null || (Number.isInteger(o.optionIndex) && Number(o.optionIndex) >= 0 && Number(o.optionIndex) <= 5)) && (o.stake === null || amount(o.stake)))) throw new Error('Incompatible PLOT market data.');
    // Only a label for grouping: without a complete one the market stays visible, with no game.
    const game = text(value.gameId) && text(value.gameName) ? { gameId: value.gameId, gameName: value.gameName } : { gameId: null, gameName: null };
    const { providerId, asset, venue, incentives, ...rest } = value;
    const provider = { ...(optional(providerId) ? {} : { providerId }), ...(asset === undefined ? {} : { asset: parseAsset(asset) }), ...(venue === undefined ? {} : { venue: parseVenue(venue) }),
      ...(incentives === undefined ? {} : { incentives: parseIncentives(incentives, (value.options as { id: string }[]).map(o => o.id)) }) };
    const market = {...rest, ...provider, ...game, broadcasterLogin: value.broadcasterLogin ?? null, broadcasterName: value.broadcasterName ?? null, match: parseMatch(value.match)} as PlotReadMarket;
    if (market.chainStatus === null && (market.options.some(o => o.stake !== null || o.optionIndex !== null) || market.streamerFee !== null || market.treasuryFee !== null || market.streamerBps !== null || market.treasuryBps !== null)) throw new Error('Inconsistent chain state.');
    if (market.chainStatus !== null && (market.options.some(o => o.stake === null || o.optionIndex === null) || new Set(market.options.map(o => o.optionIndex)).size !== market.options.length || market.options.some(o => o.optionIndex! >= market.options.length))) throw new Error('Incomplete chain options.');
    return market;
  });
}
export class PlotHttpReadClient implements PlotReadPort {
  constructor(private readonly base: string, private readonly request: Fetcher = (url,init) => fetch(url,init)) {}
  async markets(ids?: readonly string[]) {
    const query = ids?.length ? `?ids=${ids.map(encodeURIComponent).join(',')}` : '';
    const response = await this.request(`${this.base}/api/plot/v1/markets${query}`, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('Could not load PLOT markets.');
    return parsePlotMarkets(await response.json());
  }
}
/** Human channel label: the Twitch login when known, never only the numeric id unless nothing else exists. */
export function plotChannelLabel(market: Pick<PlotReadMarket, 'broadcasterId' | 'broadcasterLogin'>): string { return market.broadcasterLogin ?? market.broadcasterId; }
/** Search over the id, login and display name, so a streamer is found by the name viewers know. */
export function plotChannelMatches(market: Pick<PlotReadMarket, 'broadcasterId' | 'broadcasterLogin' | 'broadcasterName'>, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/^@/, '');
  return [market.broadcasterId, market.broadcasterLogin, market.broadcasterName].some(v => !!v && v.toLowerCase().includes(q));
}
/** Search over the game name and its initials, so "lol" finds League of Legends. */
export function plotGameMatches(market: Pick<PlotReadMarket, 'gameName'>, query: string): boolean {
  const q = query.trim().toLowerCase(), name = market.gameName?.toLowerCase();
  if (!q || !name) return false;
  const initials = name.split(/[^\p{L}\p{N}]+/u).map(word => word.slice(0, 1)).join('');
  return name.includes(q) || (q.length > 1 && initials.startsWith(q));
}
export type PlotGameGroup<M> = { id: string; name: string; markets: M[] };
/** Markets by game in alphabetical order, so groups do not move between refreshes. Unknown games go last. */
export function groupByGame<M extends Pick<PlotReadMarket, 'gameId' | 'gameName'>>(markets: M[]): PlotGameGroup<M>[] {
  const groups = new Map<string, PlotGameGroup<M>>();
  for (const market of markets) {
    const id = market.gameId ?? 'other', group = groups.get(id);
    if (group) group.markets.push(market); else groups.set(id, { id, name: market.gameName ?? 'Other', markets: [market] });
  }
  return [...groups.values()].sort((a, b) => Number(a.id === 'other') - Number(b.id === 'other') || a.name.localeCompare(b.name));
}
