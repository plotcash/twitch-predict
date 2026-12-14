import { z } from 'zod';
import { CoinGeckoClient, type CoinGeckoErrorReason, type CoinGeckoResult } from '../coingecko/client.js';
import type { CoinMarket, CoinSearchHit } from '../coingecko/schemas.js';
import { pickConfirmedPool, type PoolRejection } from '../trading/stats.js';
import type { PoolStats, TradingAsset, TradingTemplate } from '../trading/types.js';
import { TwitchStream } from '../twitch-stream.js';
import type { Database } from './database.js';

const COIN_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const LOGIN = /^[a-z0-9_]{1,40}$/;
const MAX_CANDIDATES = 5;
const MAX_COINS = 3;
const MAX_TOKENS = 2;

export const TRADING_TEMPLATES = ['direction', 'move', 'momentum'] as const satisfies readonly TradingTemplate[];
export const TRADING_WINDOWS = [15, 30, 60] as const;
export const TRADING_SOURCES = ['operator', 'streamer', 'chat'] as const;
export type TradingAssetSource = (typeof TRADING_SOURCES)[number];

export const tradingSettingsSchema = z.object({
  autoOpen: z.boolean().default(false),
  templates: z.array(z.enum(TRADING_TEMPLATES)).min(1).max(TRADING_TEMPLATES.length)
    .refine(templates => new Set(templates).size === templates.length, 'Repeated template').default(['direction', 'move']),
  windowMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).default(15),
  /** Minutes between automatic markets; windows are aligned to 5 minutes, so the cadence is too. */
  cadenceMinutes: z.number().int().min(5).max(240).multipleOf(5).default(20),
  /** How long bets stay open. */
  betSeconds: z.number().int().min(60).max(300).default(180),
}).strict();
export type TradingSettings = z.output<typeof tradingSettingsSchema>;
export const DEFAULT_TRADING_SETTINGS: TradingSettings = tradingSettingsSchema.parse({});

const label = z.string().trim().min(1).max(80);
export const tradingAssetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('coin'), coingeckoId: z.string().regex(COIN_ID), symbol: label, name: label }).strict(),
  z.object({ kind: z.literal('solana_token'), mint: z.string().regex(SOLANA_ADDRESS), pool: z.string().regex(SOLANA_ADDRESS), symbol: label, name: label }).strict(),
]) satisfies z.ZodType<TradingAsset>;

/** What a person picks from the candidates; the server looks the asset up again before saving it. */
export const tradingAssetRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('coin'), coingeckoId: z.string().regex(COIN_ID) }).strict(),
  z.object({ kind: z.literal('solana_token'), mint: z.string().regex(SOLANA_ADDRESS) }).strict(),
]);
export type TradingAssetRef = z.output<typeof tradingAssetRefSchema>;

export const tradingQuerySchema = z.string().trim().min(1).max(64);

export type TradingLiquidity =
  | { kind: 'market'; volume24hUsd: number | null; marketCapUsd: number | null }
  | { kind: 'pool'; pool: string; poolName: string; dex: string | null; reserveUsd: number; volume1hUsd: number; uniqueTraders1h: number };

export type TradingUnavailableReason = 'no_price' | 'no_reference_pool';

/** One search result. `asset` is set only when it can be picked; otherwise `unavailable` says why. */
export type TradingCandidate = {
  ref: TradingAssetRef;
  symbol: string;
  name: string;
  source: 'coingecko' | 'geckoterminal';
  priceUsd: number | null;
  change24hPct: number | null;
  marketCapRank: number | null;
  liquidity: TradingLiquidity | null;
  asset: TradingAsset | null;
  unavailable: { reason: TradingUnavailableReason; rejected?: Partial<Record<PoolRejection, number>> } | null;
};

export type TradingChannel = {
  login: string;
  twitchId: string | null;
  displayName: string;
  asset: TradingAsset | null;
  assetSource: TradingAssetSource | null;
  assetUpdatedAt: string | null;
  settings: TradingSettings;
  /** 0 while nothing is saved for the channel. */
  revision: number;
};

export type TradingChannelIdentity = { login: string; twitchId: string; displayName: string };

/** CoinGecko could not answer: not configured, rate limited or down. */
export class TradingDataUnavailable extends Error {
  constructor(readonly reason: CoinGeckoErrorReason, readonly retryAfterMs?: number) {
    super(reason === 'not_configured' ? 'CoinGecko is not configured.' : reason === 'rate_limited' ? 'CoinGecko is busy. Try again in a minute.' : 'CoinGecko did not respond. Try again.');
  }
}
/** The settings changed since the caller read them. */
export class TradingConflict extends Error {}
/** A request that can never succeed as sent. */
export class TradingInputError extends Error {}

export type TradingSources = {
  coingecko: Pick<CoinGeckoClient, 'searchCoins' | 'searchPools' | 'coinMarkets' | 'token' | 'tokenPools' | 'coinMarket' | 'marketChartRange' | 'pool' | 'tokenInfo' | 'poolOhlcvMinute'>;
  stream: Pick<TwitchStream, 'info'>;
};

type Row = {
  login: string; twitch_id: string | null; display_name: string | null; asset: unknown; settings: unknown;
  revision: number; asset_source: TradingAssetSource | null; asset_updated_at: Date | null;
};
type Failure = Extract<CoinGeckoResult<never>, { ok: false }>;

const COLUMNS = 'login,twitch_id,display_name,asset,settings,revision,asset_source,asset_updated_at';
const identitySchema = z.object({
  login: z.string().regex(LOGIN),
  twitchId: z.string().regex(/^[0-9]{1,40}$/),
  displayName: z.string().trim().min(1).max(80),
});
const configureInput = z.object({ settings: tradingSettingsSchema, revision: z.number().int().min(0) }).strict();

function settingsOf(value: unknown): TradingSettings {
  const parsed = tradingSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_TRADING_SETTINGS;
}

function toChannel(row: Row): TradingChannel {
  const asset = row.asset === null ? null : tradingAssetSchema.safeParse(row.asset);
  return {
    login: row.login,
    twitchId: row.twitch_id,
    displayName: row.display_name ?? row.login,
    asset: asset?.success ? asset.data : null,
    assetSource: asset?.success ? row.asset_source : null,
    assetUpdatedAt: asset?.success ? row.asset_updated_at?.toISOString() ?? null : null,
    settings: settingsOf(row.settings),
    revision: row.revision,
  };
}

/** The worst failure decides what the caller hears: a missing key first, then a rate limit. */
function worst(failures: Failure[]) {
  return failures.find(f => f.reason === 'not_configured') ?? failures.find(f => f.reason === 'rate_limited') ?? failures[0];
}
const unavailable = (failure: Failure) => new TradingDataUnavailable(failure.reason, failure.retryAfterMs);

function coinCandidate(hit: Pick<CoinSearchHit, 'id' | 'name' | 'symbol' | 'marketCapRank'>, market: CoinMarket | undefined): TradingCandidate {
  const symbol = hit.symbol.trim().toUpperCase().slice(0, 80) || hit.id, name = hit.name.trim().slice(0, 80) || hit.id;
  const priceUsd = market?.priceUsd ?? null;
  return {
    ref: { kind: 'coin', coingeckoId: hit.id },
    symbol, name,
    source: 'coingecko',
    priceUsd,
    change24hPct: market?.change24hPct ?? null,
    marketCapRank: market?.marketCapRank ?? hit.marketCapRank,
    liquidity: market ? { kind: 'market', volume24hUsd: market.volume24hUsd, marketCapUsd: market.marketCapUsd } : null,
    asset: priceUsd !== null && priceUsd > 0 ? { kind: 'coin', coingeckoId: hit.id, symbol, name } : null,
    unavailable: priceUsd !== null && priceUsd > 0 ? null : { reason: 'no_price' },
  };
}

function poolLiquidity(pool: PoolStats): TradingLiquidity {
  return {
    kind: 'pool', pool: pool.address, poolName: pool.name, dex: pool.dex,
    reserveUsd: pool.reserveInUsd, volume1hUsd: pool.volumeUsd.h1, uniqueTraders1h: pool.transactions.h1.uniqueTraders,
  };
}

/**
 * The one owner of `trading_channels`: what each channel is watching and its rules for automatic
 * markets. Other modules (the chat bot, market creation) read and write it only through here.
 */
export class TradingChannels {
  private readonly sources: TradingSources;

  constructor(private readonly database: Database, sources: Partial<TradingSources> = {}) {
    this.sources = { coingecko: sources.coingecko ?? new CoinGeckoClient(), stream: sources.stream ?? new TwitchStream() };
  }

  /**
   * Up to 5 candidates for a name, symbol or mint: CoinGecko coins first (validated and resolved with
   * their aggregated price), then Solana tokens CoinGecko does not list, with the reference pool
   * `pickConfirmedPool` allows. A mint CoinGecko lists comes back as its coin, never as a token: its
   * markets resolve with the aggregated price. In a name search a listed token whose coin is not
   * among the top coins is left out. `partial` is set when a source failed.
   */
  async search(input: string): Promise<{ candidates: TradingCandidate[]; partial: boolean }> {
    const query = tradingQuerySchema.parse(input);
    const cg = this.sources.coingecko;
    if (SOLANA_ADDRESS.test(query)) {
      const found = await this.resolve({ kind: 'solana_token', mint: query });
      return { candidates: found ? [found] : [], partial: false };
    }

    const [coins, pools] = await Promise.all([cg.searchCoins(query), cg.searchPools(query)]);
    if (!coins.ok && !pools.ok) throw unavailable(worst([coins, pools]));
    let partial = !coins.ok || !pools.ok;

    let coinResults: TradingCandidate[] = [];
    if (coins.ok && coins.data.length) {
      const found = await this.coinCandidates(coins.data.slice(0, MAX_COINS));
      if ('ok' in found) {
        partial = true;
        coinResults = coins.data.slice(0, MAX_COINS).map(hit => coinCandidate(hit, undefined));
      } else coinResults = found.candidates;
    }

    const mints = pools.ok ? [...new Set(pools.data.map(pool => pool.baseToken))].filter(mint => SOLANA_ADDRESS.test(mint)) : [];
    const room = Math.min(MAX_TOKENS, MAX_CANDIDATES - coinResults.length);
    const tokens = await Promise.all(mints.slice(0, room).map(mint => this.tokenCandidate(mint)));
    const tokenResults: TradingCandidate[] = [];
    for (const token of tokens) {
      if (token === null) continue;
      if ('ok' in token) { partial = true; continue; }
      if (token.listed) continue;
      tokenResults.push(token.candidate);
    }
    return { candidates: [...coinResults, ...tokenResults], partial };
  }

  /** Looks a picked candidate up again, so what gets saved never comes from the browser. */
  async resolve(input: unknown): Promise<TradingCandidate | null> {
    const ref = tradingAssetRefSchema.parse(input);
    if (ref.kind === 'coin') {
      const found = await this.coinCandidates([{ id: ref.coingeckoId, name: '', symbol: '', marketCapRank: null }]);
      if ('ok' in found) throw unavailable(found);
      return found.candidates[0] ?? null;
    }
    const token = await this.tokenCandidate(ref.mint);
    if (token === null) return null;
    if ('ok' in token) throw unavailable(token);
    if (!token.listed) return token.candidate;
    const found = await this.coinCandidates([token.listed]);
    if ('ok' in found) throw unavailable(found);
    return found.candidates[0] ?? null;
  }

  async getTradingChannel(login: string): Promise<TradingChannel | null> {
    if (!LOGIN.test(login)) return null;
    const { rows } = await this.database.query<Row>(`SELECT ${COLUMNS} FROM plot_private.trading_channels WHERE namespace=$1 AND login=$2`, [this.database.namespace, login]);
    return rows[0] ? toChannel(rows[0]) : null;
  }

  /** The saved channel, or its defaults (revision 0) when nothing is saved yet. */
  async channelOrDefaults(identity: Pick<TradingChannelIdentity, 'login' | 'displayName'> & { twitchId: string | null }): Promise<TradingChannel> {
    const saved = await this.getTradingChannel(identity.login);
    if (saved && (!saved.twitchId || !identity.twitchId || saved.twitchId === identity.twitchId)) return saved;
    return {
      login: identity.login, twitchId: identity.twitchId, displayName: identity.displayName,
      asset: null, assetSource: null, assetUpdatedAt: null, settings: DEFAULT_TRADING_SETTINGS, revision: saved?.revision ?? 0,
    };
  }

  /** Channels with automatic markets on, an asset and a known Twitch id: the trading creation worker's list. */
  async autoOpenChannels(): Promise<TradingChannel[]> {
    const { rows } = await this.database.query<Row>(`SELECT ${COLUMNS} FROM plot_private.trading_channels
     WHERE namespace=$1 AND asset IS NOT NULL AND twitch_id IS NOT NULL AND settings->>'autoOpen'='true' ORDER BY login`, [this.database.namespace]);
    return rows.map(toChannel).filter(channel => channel.asset !== null && channel.settings.autoOpen);
  }

  /** Every streamer channel plus every channel with a trading setup, for the operator's list. */
  async channels() {
    const { rows } = await this.database.query<{ login: string; display_name: string | null; asset: unknown }>(`SELECT candidates.login,
     coalesce(max(trading.display_name),max(candidates.display_name)) AS display_name,max(trading.asset::text)::jsonb AS asset FROM (
      SELECT twitch.login,twitch.display_name FROM plot_private.account_identities twitch
      JOIN plot_private.identity_roles role ON role.namespace=twitch.namespace AND role.account_id=twitch.account_id AND role.is_streamer
      WHERE twitch.namespace=$1 AND twitch.provider='twitch' AND twitch.login IS NOT NULL
      UNION ALL SELECT login,display_name FROM plot_private.trading_channels WHERE namespace=$1
     ) candidates LEFT JOIN plot_private.trading_channels trading ON trading.namespace=$1 AND trading.login=candidates.login
     GROUP BY candidates.login ORDER BY candidates.login`, [this.database.namespace]);
    return rows.map(row => {
      const asset = row.asset === null ? null : tradingAssetSchema.safeParse(row.asset);
      return { login: row.login, displayName: row.display_name ?? row.login, asset: asset?.success ? asset.data : null };
    });
  }

  /** The Twitch id and name behind a login the operator typed. */
  async operatorIdentity(login: string): Promise<TradingChannelIdentity> {
    if (!LOGIN.test(login)) throw new TradingInputError('Invalid Twitch username.');
    // Twitch says why in Spanish (no such channel, Twitch down); the operator only needs to know it could not be checked.
    const info = await this.sources.stream.info(login).catch(() => { throw new TradingInputError(`Could not verify the Twitch channel @${login}.`); });
    if (info.login !== login || !info.id || !/^[0-9]{1,40}$/.test(info.id)) throw new TradingInputError(`Could not verify the Twitch channel @${login}.`);
    return { login, twitchId: info.id, displayName: info.displayName?.trim().slice(0, 80) || login };
  }

  /**
   * Sets what the channel is watching. Only a candidate that can be picked is accepted; the caller
   * gets it from `search` or `resolve`. The chat bot (#185) uses this with source 'chat'.
   */
  async setTradingAsset(channel: TradingChannelIdentity, candidate: TradingCandidate, source: TradingAssetSource): Promise<TradingChannel> {
    if (!candidate.asset) throw new TradingInputError(candidate.unavailable?.reason === 'no_reference_pool'
      ? `${candidate.symbol} has no pool safe enough to price it.` : `${candidate.symbol} has no price right now.`);
    const asset = tradingAssetSchema.parse(candidate.asset);
    const identity = identitySchema.parse(channel);
    if (!TRADING_SOURCES.includes(source)) throw new TradingInputError('Invalid source.');
    return this.write(identity, current => ({ settings: current?.settings ?? DEFAULT_TRADING_SETTINGS, asset, source }));
  }

  /** Saves the rules for automatic markets. `revision` is the one the caller read (0 for none). */
  async configure(channel: TradingChannelIdentity, input: unknown): Promise<TradingChannel> {
    const { settings, revision } = configureInput.parse(input);
    const identity = identitySchema.parse(channel);
    return this.write(identity, current => {
      if ((current?.revision ?? 0) !== revision) throw new TradingConflict('The trading settings changed. Reload and try again.');
      return { settings, asset: current?.asset ?? null, source: current?.assetSource ?? null, keepAssetTime: true };
    });
  }

  private async write(
    identity: TradingChannelIdentity,
    next: (current: TradingChannel | null) => { settings: TradingSettings; asset: TradingAsset | null; source: TradingAssetSource | null; keepAssetTime?: boolean },
  ): Promise<TradingChannel> {
    return this.database.transaction(async () => {
      await this.database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['trading', this.database.namespace, identity.login])]);
      const saved = await this.getTradingChannel(identity.login);
      // A login Twitch gave to another account starts over: the new owner inherits nothing.
      const current = saved && saved.twitchId && saved.twitchId !== identity.twitchId ? { ...saved, asset: null, assetSource: null, settings: DEFAULT_TRADING_SETTINGS } : saved;
      const { settings, asset, source, keepAssetTime } = next(current);
      const { rows } = await this.database.query<Row>(`INSERT INTO plot_private.trading_channels(namespace,login,twitch_id,display_name,asset,settings,asset_source,asset_updated_at)
       VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,CASE WHEN $5::jsonb IS NULL THEN NULL ELSE now() END)
       ON CONFLICT(namespace,login) DO UPDATE SET twitch_id=excluded.twitch_id,display_name=excluded.display_name,asset=excluded.asset,settings=excluded.settings,
        asset_source=excluded.asset_source,revision=trading_channels.revision+1,
        asset_updated_at=CASE WHEN excluded.asset IS NULL THEN NULL WHEN $8 AND trading_channels.asset_updated_at IS NOT NULL THEN trading_channels.asset_updated_at ELSE now() END
       RETURNING ${COLUMNS}`,
      [this.database.namespace, identity.login, identity.twitchId, identity.displayName, asset && JSON.stringify(asset), JSON.stringify(settings), source, keepAssetTime === true]);
      return toChannel(rows[0]);
    });
  }

  private async coinCandidates(hits: Pick<CoinSearchHit, 'id' | 'name' | 'symbol' | 'marketCapRank'>[]): Promise<{ candidates: TradingCandidate[] } | Failure> {
    const markets = await this.sources.coingecko.coinMarkets(hits.map(hit => hit.id));
    if (!markets.ok) return markets.reason === 'not_found' ? { candidates: [] } : markets;
    return {
      candidates: hits.flatMap(hit => {
        const market = markets.data.find(entry => entry.id === hit.id);
        if (!market && !hit.name) return [];
        return [coinCandidate(hit.name ? hit : { id: hit.id, name: market!.name, symbol: market!.symbol, marketCapRank: market!.marketCapRank }, market)];
      }),
    };
  }

  /**
   * A Solana token. One CoinGecko lists comes back as `listed` (the caller offers its coin). One it
   * does not list is priced by its reference pool, which another active pool must confirm within 1%:
   * GeckoTerminal's own token price comes from its top pool, so comparing against it would be circular.
   */
  private async tokenCandidate(mint: string): Promise<{ candidate: TradingCandidate; listed: Pick<CoinSearchHit, 'id' | 'name' | 'symbol' | 'marketCapRank'> | null } | Failure | null> {
    const cg = this.sources.coingecko;
    const [token, pools] = await Promise.all([cg.token(mint), cg.tokenPools(mint)]);
    if (!token.ok) return token.reason === 'not_found' ? null : token;
    const { symbol: rawSymbol, name: rawName, priceUsd, coingeckoCoinId } = token.data;
    const symbol = rawSymbol.trim().slice(0, 80) || mint.slice(0, 6), name = rawName.trim().slice(0, 80) || symbol;
    const base = { ref: { kind: 'solana_token' as const, mint }, symbol, name, source: 'geckoterminal' as const, priceUsd, change24hPct: null, marketCapRank: null };
    const unpriced = (unavailable: TradingCandidate['unavailable']) => ({ candidate: { ...base, liquidity: null, asset: null, unavailable }, listed: null });
    if (coingeckoCoinId && COIN_ID.test(coingeckoCoinId)) {
      return { ...unpriced({ reason: 'no_price' }), listed: { id: coingeckoCoinId, name, symbol, marketCapRank: null } };
    }
    if (!pools.ok) return pools.reason === 'not_found' ? unpriced({ reason: 'no_reference_pool', rejected: {} }) : pools;
    const pick = pickConfirmedPool(pools.data);
    if (!pick.ok) {
      const rejected: Partial<Record<PoolRejection, number>> = {};
      for (const entry of pick.rejected) rejected[entry.reason] = (rejected[entry.reason] ?? 0) + 1;
      return unpriced({ reason: 'no_reference_pool', rejected });
    }
    return {
      candidate: { ...base, priceUsd: pick.pool.priceUsd, liquidity: poolLiquidity(pick.pool), asset: { kind: 'solana_token', mint, pool: pick.pool.address, symbol, name }, unavailable: null },
      listed: null,
    };
  }
}
