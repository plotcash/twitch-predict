import { formatPercent, formatPriceUsd } from '../trading/format.js';
import type { TradingAsset, TradingEvidence } from '../trading/types.js';
import { readMarkets } from '../markets/read.js';
import type { MarketProviders } from '../markets/registry.js';
import type { Database } from './database.js';
import { TradingDataUnavailable, TradingInputError, tradingQuerySchema, type TradingCandidate, type TradingChannels } from './trading-channels.js';
import type { TradingContextService } from './trading-context.js';

/** A badge from the `channel.chat.message` EventSub event. */
export type ChatBadge = { set_id: string; id?: string };
export type CoinChatter = { chatterId: string; broadcasterId: string; badges: ChatBadge[] };
export type CoinChannel = { id: string; login: string; displayName: string };
/** A chat message the bot may queue: built only when its id was never queued, so an announced market costs nothing. */
export type ChatAnnouncement = { id: string; message: () => Promise<string> };

/** Per channel and per minute: changes (each costs up to 7 CoinGecko calls) and lookups of the current coin. */
export const COIN_LIMITS = { change: 6, show: 4 } as const;
/** The namespace budget the trading search route also spends, so chat and panels share one CoinGecko allowance. */
const SEARCH_TOTAL = { name: 'trading-search', perMinute: 60 } as const;
/** Results older than this are not announced when the bot (re)connects. */
const RESULT_FRESH_MS = 30 * 60_000;
const COIN_MODERATORS = new Set(['broadcaster', 'moderator', 'lead_moderator']);
/** Zero-width and tag characters some chat clients append to repeat a message. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]|\u{E0000}|[\u{E0001}-\u{E007F}]/gu;

/** `!coin` alone (query null) or `!coin <symbol | name | mint>`; anything else is not the command. */
export function parseCoinCommand(text: string): { query: string | null } | null {
  const match = /^!coin(?:\s+(.*))?$/is.exec(text.replace(INVISIBLE, '').trim());
  if (!match) return null;
  const query = (match[1] ?? '').trim().replace(/^\$(?=\S)/, '');
  return { query: query || null };
}

/** Only the broadcaster or a moderator changes the coin, as Twitch reports it in the event's badges. */
export function canChangeCoin(chatter: CoinChatter) {
  return chatter.chatterId === chatter.broadcasterId || chatter.badges.some(badge => COIN_MODERATORS.has(badge.set_id));
}

const signedPercent = (value: number) => value > 0 ? `+${formatPercent(value)}` : value < 0 ? `−${formatPercent(value)}` : '0.00%';
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** Twitch drops chat messages longer than this, in characters. */
export const CHAT_MESSAGE_MAX = 500;

/** Who the price data shown in a chat message comes from, as CoinGecko's attribution guidelines ask to credit it. */
export const assetSourceName = (asset: Pick<TradingAsset, 'kind'>) => asset.kind === 'coin' ? 'CoinGecko' : 'GeckoTerminal';
const candidateSourceName = (candidate: Pick<TradingCandidate, 'source'>) => candidate.source === 'coingecko' ? 'CoinGecko' : 'GeckoTerminal';

/** "SOL $59.55 (−0.50% 24h)", or just the price when there is no 24 h change (a pool-priced token). */
export function quoteText(symbol: string, priceUsd: number | null, change24hPct: number | null) {
  if (priceUsd === null || !Number.isFinite(priceUsd)) return symbol;
  return `${symbol} ${formatPriceUsd(priceUsd)}${change24hPct === null || !Number.isFinite(change24hPct) ? '' : ` (${signedPercent(change24hPct)} 24h)`}`;
}

/** The quote with its source credit ("SOL $59.55 (−0.50% 24h) via CoinGecko"), or just the symbol when there is no price to credit. */
export function creditedQuote(symbol: string, priceUsd: number | null, change24hPct: number | null, source: string) {
  const quote = quoteText(symbol, priceUsd, change24hPct);
  return quote === symbol ? quote : `${quote} via ${source}`;
}

/** Shortens the title with "…" so the whole message, credit included, fits in one chat message. */
export function fitTitle(title: string, rest: number) {
  const chars = [...title.replace(/\s+/g, ' ').trim()], room = Math.max(1, CHAT_MESSAGE_MAX - rest);
  return chars.length <= room ? chars.join('') : `${chars.slice(0, room - 1).join('').trimEnd()}…`;
}

export type CoinPick = { kind: 'pick'; candidate: TradingCandidate } | { kind: 'choose'; options: TradingCandidate[] } | { kind: 'none'; reason: string };

const exact = (query: string, candidate: TradingCandidate) => {
  const q = query.toLowerCase();
  return candidate.symbol.toLowerCase() === q || candidate.name.toLowerCase() === q
    || (candidate.ref.kind === 'coin' ? candidate.ref.coingeckoId === q : candidate.ref.mint === query);
};
const refText = (candidate: TradingCandidate) => candidate.ref.kind === 'coin' ? candidate.ref.coingeckoId : candidate.ref.mint;

/**
 * Picks the one candidate a chat command means, or says why not. One candidate that can be priced wins; among
 * several, a single exact match (symbol, name, CoinGecko id or mint) does, or the clear leader by market cap
 * among exact matches (no other ranked one within 5×). Otherwise the chat gets the options and nothing changes.
 */
export function pickCoin(query: string, candidates: TradingCandidate[], partial = false): CoinPick {
  const valid = candidates.filter(candidate => candidate.asset);
  if (valid.length === 1) return { kind: 'pick', candidate: valid[0] };
  if (valid.length > 1) {
    const matches = valid.filter(candidate => exact(query, candidate));
    if (matches.length === 1) return { kind: 'pick', candidate: matches[0] };
    const ranked = [...matches].filter(candidate => candidate.marketCapRank !== null).sort((a, b) => a.marketCapRank! - b.marketCapRank!);
    if (ranked.length && (ranked.length === 1 || ranked[1].marketCapRank! >= ranked[0].marketCapRank! * 5)) return { kind: 'pick', candidate: ranked[0] };
    return { kind: 'choose', options: (matches.length > 1 ? matches : valid).slice(0, 4) };
  }
  if (candidates.length) {
    const first = candidates[0];
    return { kind: 'none', reason: first.unavailable?.reason === 'no_reference_pool'
      ? `${first.symbol} has no pool with enough trading to settle markets.` : `${first.symbol} has no CoinGecko price right now.` };
  }
  if (partial) return { kind: 'none', reason: 'CoinGecko did not answer. Try again in a minute.' };
  return { kind: 'none', reason: `No coin or Solana token matches “${query.slice(0, 44)}”.` };
}

const SOURCE_NAME = { coingecko_market_chart: 'CoinGecko', onchain_pool_ohlcv: 'GeckoTerminal' } as const;
type ReadMarket = Awaited<ReturnType<typeof readMarkets>>[number];
type ReadTrading = NonNullable<ReadMarket['trading']>;

/** The result line: the winning option, both prices with their UTC times and the change, or why it was canceled. */
export function resultText(market: { title: string | null; options: { id: string; label: string | null }[]; winnerId: string | null }, trading: Pick<ReadTrading, 'asset' | 'source'> & { evidence: TradingEvidence }) {
  const { evidence } = trading, title = market.title ?? 'Prediction';
  if (evidence.cancelReason) {
    const why = evidence.cancelReason === 'data_unavailable' ? 'the price source did not answer' : evidence.cancelReason === 'missing_point' ? 'a price for the window was missing' : 'the window was invalid';
    return `Canceled: ${title} No result because ${why}, so every bet is refunded.`;
  }
  const winner = market.options.find(option => option.id === market.winnerId)?.label ?? (evidence.side === 'yes' ? 'Yes' : 'No');
  const [start, end] = [...evidence.points].sort((a, b) => a.at - b.at);
  const prices = start && end
    ? ` ${trading.asset.symbol} ${formatPriceUsd(start.price)} at ${hhmm(start.at)} UTC → ${formatPriceUsd(end.price)} at ${hhmm(end.at)} UTC${evidence.changePct === undefined ? '' : ` (${signedPercent(evidence.changePct)})`}.`
    : '';
  return `Result: ${title} Winner: ${winner}.${prices} Data: ${SOURCE_NAME[trading.source]}.`;
}

export type TradingChatOptions = {
  channels: Pick<TradingChannels, 'search' | 'setTradingAsset' | 'getTradingChannel'>;
  context: Pick<TradingContextService, 'get'>;
  providers?: MarketProviders;
  now?: () => number;
};

/**
 * The trading side of the chat bot (#185), built only while PLOT_TRADING_ENABLED is on: the `!coin` command and the
 * announcements of trading markets. It writes the channel's asset only through `TradingChannels.setTradingAsset`.
 */
export class TradingChat {
  private readonly now: () => number;
  constructor(private readonly database: Database, private readonly options: TradingChatOptions) { this.now = options.now ?? Date.now; }

  private async quote(asset: TradingAsset) {
    try { return await this.options.context.get(asset); } catch { return null; }
  }

  /**
   * The reply to a `!coin` message, or null when the bot stays quiet (not the command, or someone else trying to change
   * the coin). `limited` is set when the reply only says the channel used up its budget for the minute.
   */
  async command(channel: CoinChannel, chatter: CoinChatter, text: string): Promise<{ reply: string; limited?: boolean } | null> {
    const parsed = parseCoinCommand(text);
    if (!parsed) return null;
    if (parsed.query === null) {
      if (!await this.database.allowRequest(`trading-chat-show:${channel.id}`, COIN_LIMITS.show)) return null;
      const saved = await this.options.channels.getTradingChannel(channel.login);
      const asset = saved && (!saved.twitchId || saved.twitchId === channel.id) ? saved.asset : null;
      if (!asset) return { reply: 'No coin set yet. The streamer or a mod can set one with !coin <symbol>.' };
      const context = await this.quote(asset);
      return { reply: `Watching: ${creditedQuote(asset.symbol, context?.priceUsd ?? null, context?.change24hPct ?? null, assetSourceName(asset))}` };
    }
    if (!canChangeCoin(chatter)) return null;
    const query = tradingQuerySchema.safeParse(parsed.query);
    if (!query.success) return { reply: 'Use !coin <symbol>, !coin <name> or !coin <Solana mint>.' };
    if (!await this.database.allowRequest(`trading-chat-change:${channel.id}`, COIN_LIMITS.change) || !await this.database.allowRequest(SEARCH_TOTAL.name, SEARCH_TOTAL.perMinute)) {
      return { reply: 'Too many coin changes. Try again in a minute.', limited: true };
    }
    let pick: CoinPick;
    try {
      const found = await this.options.channels.search(query.data);
      pick = pickCoin(query.data, found.candidates, found.partial);
    } catch (error) {
      if (error instanceof TradingDataUnavailable) return { reply: 'CoinGecko did not answer. Try again in a minute.' };
      throw error;
    }
    if (pick.kind === 'none') return { reply: `${pick.reason} Nothing changed.` };
    if (pick.kind === 'choose') {
      return { reply: `Several matches, nothing changed. Pick one: ${pick.options.map(option => `${option.symbol} (${option.name}) !coin ${refText(option)}`).join(' · ')}` };
    }
    try {
      await this.options.channels.setTradingAsset({ login: channel.login, twitchId: channel.id, displayName: channel.displayName }, pick.candidate, 'chat');
    } catch (error) {
      if (error instanceof TradingInputError) return { reply: `${error.message} Nothing changed.` };
      throw error;
    }
    return { reply: `Now: ${creditedQuote(pick.candidate.symbol, pick.candidate.priceUsd, pick.candidate.change24hPct, candidateSourceName(pick.candidate))}` };
  }

  /**
   * One message per trading market of the channel: when it opens for bets (same id as the generic prediction
   * announcement, so a market is never announced twice) and when it is decided, with both prices.
   */
  async announcements(channelId: string, url: string): Promise<ChatAnnouncement[]> {
    if (!this.options.providers) return [];
    const now = this.now(), markets = await readMarkets(this.database, this.options.providers, { kind: 'broadcaster', id: channelId });
    const list: ChatAnnouncement[] = [];
    for (const market of markets) {
      const trading = market.trading;
      if (!trading) continue;
      if (!trading.evidence && market.chainStatus === 'open' && Date.parse(market.closesAt) > now) {
        list.push({ id: `prediction:${channelId}:${market.id}`, message: async () => {
          const context = await this.quote(trading.asset);
          const quote = creditedQuote(trading.asset.symbol, context?.priceUsd ?? null, context?.change24hPct ?? null, assetSourceName(trading.asset)).replace(/ \((.*)\)( via |$)/, ', $1$2');
          const rest = `${context ? ` ${quote}.` : ''} Predict: ${url}`;
          return `New market: ${fitTitle(market.title ?? 'Prediction', [...'New market: '].length + [...rest].length)}${rest}`;
        } });
      }
      const evidence = trading.evidence;
      if (evidence && now - Date.parse(evidence.decidedAt) < RESULT_FRESH_MS) {
        list.push({ id: `trading-result:${channelId}:${market.id}`, message: async () => resultText(market, { ...trading, evidence }) });
      }
    }
    return list;
  }
}
