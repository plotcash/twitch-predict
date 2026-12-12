import type { z } from 'zod';
import { sanitizeErrorMessage } from '../cloud/lol-creation.js';
import type { PoolStats, PricePoint } from '../trading/types.js';
import { coingeckoConfig, type CoinGeckoConfig } from './config.js';
import {
  coinMarketsSchema, marketChartSchema, ohlcvSchema, poolListSchema, poolSchema, searchSchema, simplePriceSchema,
  tokenInfoSchema, tokenSchema, tradesSchema,
  type CoinMarket, type CoinSearchHit, type OhlcvCandle, type OnchainToken, type OnchainTokenInfo, type PoolTrade, type SimplePrice,
} from './schemas.js';

export type CoinGeckoErrorReason = 'rate_limited' | 'plan_restricted' | 'not_found' | 'upstream' | 'invalid_response' | 'not_configured';

/** Endpoint path and query parameters. The key travels in a header and never shows up here. */
export type CoinGeckoRequest = { endpoint: string; params: Record<string, string> };

export type CoinGeckoResult<T> =
  | { ok: true; data: T; request: CoinGeckoRequest; fetchedAt: string; cached: boolean }
  | { ok: false; reason: CoinGeckoErrorReason; message: string; request: CoinGeckoRequest; status?: number; retryAfterMs?: number; local?: true };

export type CoinGeckoClientOptions = {
  config?: CoinGeckoConfig;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  ttlMs?: number;
  maxCacheEntries?: number;
  serverErrorBackoffMs?: number;
  log?: (message: string) => void;
  /**
   * A quota shared with other clients of the same key, asked before each call: `take` returns the call's handle or
   * null when no place may be taken, `release` gives the place back when the call never reached CoinGecko, and
   * `limited`/`failing` hear about a 429 or a 5xx so the other clients can wait too. See `trading-budget.ts`.
   */
  quota?: readonly [QuotaPort];
  /** The tier this client's calls take from the shared quota (default `main`). */
  quotaKind?: QuotaCall['kind'];
};

export type QuotaCall = { kind: 'resolve' | 'main' | 'optional' };
export type QuotaPort = {
  take: (kind: QuotaCall['kind']) => unknown | null;
  /** `sent`: the call reached CoinGecko; otherwise it was refused locally and its place is free again. */
  release: (place: unknown, outcome: { sent: boolean; status?: number; retryAfterMs?: number }) => void;
  limited: (retryAfterMs: number) => void;
  failing: (backoffMs: number) => void;
};

type Failure = Extract<CoinGeckoResult<never>, { ok: false }>;
type Success<T> = Extract<CoinGeckoResult<T>, { ok: true }>;

const COIN_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ONCHAIN = '/onchain/networks/solana';
const DEFAULT_BLOCK_MS = 60_000;
const DEFAULT_SERVER_ERROR_BACKOFF_MS = 5_000;
const MINUTE_MS = 60_000;

const KEY_ERRORS = new Set([10010, 10011, 10012]);

export class CoinGeckoClient {
  private readonly config: CoinGeckoConfig;
  private readonly transport: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly ttlMs: number;
  private readonly maxCacheEntries: number;
  private readonly serverErrorBackoffMs: number;
  private readonly log: (message: string) => void;
  private readonly quota: QuotaPort | undefined;
  private readonly quotaKind: QuotaCall['kind'];
  private readonly cache = new Map<string, { expires: number; result: Success<unknown> }>();
  private readonly inflight = new Map<string, Promise<CoinGeckoResult<unknown>>>();
  private readonly calls: number[] = [];
  private blockedUntil = 0;
  private backoffUntil = 0;

  constructor(options: CoinGeckoClientOptions = {}) {
    this.config = options.config ?? coingeckoConfig(process.env);
    this.transport = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.ttlMs = options.ttlMs ?? 30_000;
    this.maxCacheEntries = options.maxCacheEntries ?? 500;
    this.serverErrorBackoffMs = options.serverErrorBackoffMs ?? DEFAULT_SERVER_ERROR_BACKOFF_MS;
    this.log = options.log ?? (() => {});
    this.quota = options.quota?.[0];
    this.quotaKind = options.quotaKind ?? 'main';
  }

  get plan() {
    return this.config.plan;
  }

  /** The URL a request goes to (never with the key, which travels in a header). */
  requestUrl(request: CoinGeckoRequest) {
    const { endpoint, params } = request;
    const query = new URLSearchParams(Object.entries(params).sort(([a], [b]) => a.localeCompare(b))).toString();
    const onchain = this.config.onchainBaseUrl !== undefined && endpoint.startsWith('/onchain/');
    const base = onchain ? `${this.config.onchainBaseUrl}${endpoint.slice('/onchain'.length)}` : `${this.config.baseUrl}${endpoint}`;
    return `${base}${query ? `?${query}` : ''}`;
  }

  /** A key, or the keyless public plan. */
  get configured() {
    return this.config.apiKey !== undefined || this.config.plan === 'public';
  }

  simplePrice(coinId: string): Promise<CoinGeckoResult<SimplePrice>> {
    if (!COIN_ID.test(coinId)) return Promise.resolve(this.invalid('/simple/price', { ids: coinId }, 'invalid coin id'));
    return this.get('/simple/price', { ids: coinId, vs_currencies: 'usd', include_24hr_change: 'true', include_last_updated_at: 'true' },
      simplePriceSchema, (data): SimplePrice | undefined => {
        const entry = data[coinId];
        return entry && { price: entry.usd, change24hPct: entry.usd_24h_change ?? null, lastUpdatedAt: entry.last_updated_at ?? null };
      });
  }

  /** `from` and `to` are epoch milliseconds. Inside the last day the points are 5 minutes apart. */
  marketChartRange(coinId: string, from: number, to: number): Promise<CoinGeckoResult<PricePoint[]>> {
    if (!COIN_ID.test(coinId) || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      return Promise.resolve(this.invalid(`/coins/${coinId}/market_chart/range`, { from: String(from), to: String(to) }, 'invalid coin id or range'));
    }
    return this.get(`/coins/${coinId}/market_chart/range`,
      { vs_currency: 'usd', from: String(Math.floor(from / 1000)), to: String(Math.ceil(to / 1000)) }, marketChartSchema);
  }

  coinMarket(coinId: string): Promise<CoinGeckoResult<CoinMarket>> {
    if (!COIN_ID.test(coinId)) return Promise.resolve(this.invalid('/coins/markets', { ids: coinId }, 'invalid coin id'));
    return this.get('/coins/markets', { vs_currency: 'usd', ids: coinId }, coinMarketsSchema, coins => coins[0]);
  }

  /** One call for several coins. Coins CoinGecko does not know are missing from the result. */
  coinMarkets(coinIds: string[]): Promise<CoinGeckoResult<CoinMarket[]>> {
    const ids = [...new Set(coinIds)];
    if (!ids.length || ids.length > 50 || !ids.every(id => COIN_ID.test(id))) return Promise.resolve(this.invalid('/coins/markets', { ids: ids.join(',') }, 'invalid coin ids'));
    return this.get('/coins/markets', { vs_currency: 'usd', ids: ids.join(',') }, coinMarketsSchema);
  }

  searchCoins(query: string): Promise<CoinGeckoResult<CoinSearchHit[]>> {
    const q = query.trim();
    if (!q || q.length > 64) return Promise.resolve(this.invalid('/search', { query: q }, 'invalid query'));
    return this.get('/search', { query: q }, searchSchema);
  }

  searchPools(query: string): Promise<CoinGeckoResult<PoolStats[]>> {
    const q = query.trim();
    if (!q || q.length > 64) return Promise.resolve(this.invalid('/onchain/search/pools', { query: q, network: 'solana' }, 'invalid query'));
    return this.get('/onchain/search/pools', { query: q, network: 'solana' }, poolListSchema());
  }

  token(address: string): Promise<CoinGeckoResult<OnchainToken>> {
    return this.onchainToken(address, '', tokenSchema);
  }

  tokenInfo(address: string): Promise<CoinGeckoResult<OnchainTokenInfo>> {
    return this.onchainToken(address, '/info', tokenInfoSchema);
  }

  /** `priceUsd` of every pool is the price of `address`, whichever side of the pair it is on. */
  tokenPools(address: string): Promise<CoinGeckoResult<PoolStats[]>> {
    return this.onchainToken(address, '/pools', poolListSchema(address));
  }

  pool(address: string): Promise<CoinGeckoResult<PoolStats>> {
    return this.onchainPool(address, '', poolSchema);
  }

  /**
   * Candles come newest first. `at` is the candle start in epoch milliseconds. `token` picks whose price
   * the candles carry: the base or quote side of the pool, or a mint that is in the pool. Pass the mint of
   * the traded asset so the candles are always its price, whichever side of the pair it is on.
   */
  poolOhlcvMinute(address: string, options: { aggregate?: 1 | 5 | 15; beforeTimestamp?: number; limit?: number; token?: 'base' | 'quote' | string } = {}): Promise<CoinGeckoResult<OhlcvCandle[]>> {
    const { aggregate = 1, beforeTimestamp, limit, token = 'base' } = options;
    const params: Record<string, string> = { aggregate: String(aggregate), currency: 'usd', token };
    const valid = [1, 5, 15].includes(aggregate)
      && (token === 'base' || token === 'quote' || SOLANA_ADDRESS.test(token))
      && (beforeTimestamp === undefined || Number.isSafeInteger(beforeTimestamp) && beforeTimestamp > 0)
      && (limit === undefined || Number.isInteger(limit) && limit >= 1 && limit <= 1000);
    if (!valid) return Promise.resolve(this.invalid(`${ONCHAIN}/pools/${address}/ohlcv/minute`, params, 'invalid ohlcv options'));
    if (beforeTimestamp !== undefined) params.before_timestamp = String(beforeTimestamp);
    if (limit !== undefined) params.limit = String(limit);
    return this.onchainPool(address, '/ohlcv/minute', ohlcvSchema, params);
  }

  poolTrades(address: string): Promise<CoinGeckoResult<PoolTrade[]>> {
    return this.onchainPool(address, '/trades', tradesSchema);
  }

  trendingPools(): Promise<CoinGeckoResult<PoolStats[]>> {
    return this.get(`${ONCHAIN}/trending_pools`, {}, poolListSchema());
  }

  private onchainToken<S extends z.ZodType>(address: string, suffix: string, schema: S) {
    if (!SOLANA_ADDRESS.test(address)) return Promise.resolve(this.invalid(`${ONCHAIN}/tokens/${address}${suffix}`, {}, 'invalid Solana address'));
    return this.get(`${ONCHAIN}/tokens/${address}${suffix}`, {}, schema);
  }

  private onchainPool<S extends z.ZodType>(address: string, suffix: string, schema: S, params: Record<string, string> = {}) {
    if (!SOLANA_ADDRESS.test(address)) return Promise.resolve(this.invalid(`${ONCHAIN}/pools/${address}${suffix}`, params, 'invalid Solana address'));
    return this.get(`${ONCHAIN}/pools/${address}${suffix}`, params, schema);
  }

  private fail(request: CoinGeckoRequest, reason: CoinGeckoErrorReason, message: string, extra: { status?: number; retryAfterMs?: number; local?: true } = {}): Failure {
    const clean = this.scrub(message);
    if (reason !== 'not_configured') this.log(`coingecko ${reason}: ${request.endpoint} ${clean}`);
    return { ok: false, reason, message: clean, request, ...extra };
  }

  private invalid(endpoint: string, params: Record<string, string>, message: string): CoinGeckoResult<never> {
    const request = { endpoint, params };
    if (!this.configured) return this.fail(request, 'not_configured', 'COINGECKO_API_KEY is not set');
    return this.fail(request, 'not_found', message);
  }

  private scrub(message: string) {
    const key = this.config.apiKey;
    return sanitizeErrorMessage(key ? message.split(key).join('[redacted]') : message);
  }

  private get<S extends z.ZodType, T = z.output<S>>(
    endpoint: string, params: Record<string, string>, schema: S, pick?: (data: z.output<S>) => T | undefined,
  ): Promise<CoinGeckoResult<T>> {
    const request: CoinGeckoRequest = { endpoint, params };
    if (!this.configured) return Promise.resolve(this.fail(request, 'not_configured', 'COINGECKO_API_KEY is not set'));
    const url = this.requestUrl(request);
    // A call that picks one entry out of the body and one that returns the whole body share a URL, so they must not share an entry.
    const key = pick ? `${url}#picked` : url;
    const hit = this.cache.get(key);
    if (hit && hit.expires > this.now()) return Promise.resolve({ ...(hit.result as Success<T>), data: structuredClone(hit.result.data) as T, cached: true });
    const pending = this.inflight.get(key);
    if (pending) return pending.then(result => result.ok ? { ...result, data: structuredClone(result.data), cached: true } : result) as Promise<CoinGeckoResult<T>>;
    const call = this.fetchOnce(url, key, request, schema, pick).finally(() => this.inflight.delete(key));
    this.inflight.set(key, call);
    return call;
  }

  private async fetchOnce<S extends z.ZodType, T>(
    url: string, key: string, request: CoinGeckoRequest, schema: S, pick?: (data: z.output<S>) => T | undefined,
  ): Promise<CoinGeckoResult<T>> {
    const now = this.now();
    // Calls refused here never reached CoinGecko: `local` tells callers they say nothing about the source.
    if (now < this.blockedUntil) return this.fail(request, 'rate_limited', 'waiting out a CoinGecko rate limit', { retryAfterMs: this.blockedUntil - now, local: true });
    if (now < this.backoffUntil) return this.fail(request, 'upstream', 'backing off after a CoinGecko server error', { retryAfterMs: this.backoffUntil - now, local: true });
    while (this.calls.length && this.calls[0] <= now - MINUTE_MS) this.calls.shift();
    if (this.calls.length >= this.config.rpm) {
      return this.fail(request, 'rate_limited', `local limit of ${this.config.rpm} calls per minute`, { retryAfterMs: this.calls[0] + MINUTE_MS - now, local: true });
    }
    // A place of the shared quota per call; a call refused here never took one, and one that went out keeps it.
    const place = this.quota?.take(this.quotaKind) ?? null;
    if (this.quota && place === null) {
      return this.fail(request, 'rate_limited', 'the shared trading budget is full', { retryAfterMs: MINUTE_MS - (now % MINUTE_MS), local: true });
    }
    this.calls.push(now);

    const settle = <R extends CoinGeckoResult<unknown>>(result: R, sent: boolean): R => {
      if (this.quota && place !== null) this.quota.release(place, { sent, ...(result.ok ? {} : { status: result.status, retryAfterMs: result.retryAfterMs }) });
      return result;
    };
    let response: Response;
    let text: string;
    try {
      response = await this.transport(url, {
        headers: { accept: 'application/json', ...(this.config.keyHeader && this.config.apiKey ? { [this.config.keyHeader]: this.config.apiKey } : {}) },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      return settle(this.fail(request, 'upstream', timedOut ? `timed out after ${this.timeoutMs} ms` : `request failed: ${error instanceof Error ? error.message : String(error)}`), false);
    }

    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const failure = this.httpFailure(request, response, body);
      if (failure.reason === 'rate_limited') this.quota?.limited(failure.retryAfterMs ?? DEFAULT_BLOCK_MS);
      if (response.status >= 500) this.quota?.failing(this.serverErrorBackoffMs);
      return settle(failure, true);
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return settle(this.fail(request, 'invalid_response', `unexpected response at ${issue?.path.join('.') || 'root'}: ${issue?.message ?? 'invalid'}`, { status: response.status }), true);
    }
    const data = pick ? pick(parsed.data) : (parsed.data as T);
    if (data === undefined) return settle(this.fail(request, 'not_found', 'no data for this asset', { status: response.status }), true);
    const result: Success<T> = { ok: true, data, request, fetchedAt: new Date(this.now()).toISOString(), cached: false };
    if (this.cache.size >= this.maxCacheEntries) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { expires: this.now() + this.ttlMs, result });
    settle({ ok: true } as CoinGeckoResult<unknown>, true);
    return { ...result, data: structuredClone(data) };
  }

  private httpFailure(request: CoinGeckoRequest, response: Response, body: unknown): Failure {
    const status = response.status;
    const { code, text } = errorDetails(body);
    const message = `HTTP ${status}${text ? `: ${text}` : ''}`;
    if (status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_BLOCK_MS;
      this.blockedUntil = this.now() + retryAfterMs;
      return this.fail(request, 'rate_limited', message, { status, retryAfterMs });
    }
    if (status === 401 || status === 403 || (status === 400 && code !== undefined && KEY_ERRORS.has(code))) return this.fail(request, 'plan_restricted', message, { status });
    if (status === 404) return this.fail(request, 'not_found', message, { status });
    if (status >= 500) this.backoffUntil = this.now() + this.serverErrorBackoffMs;
    return this.fail(request, 'upstream', message, { status });
  }
}

function errorDetails(body: unknown): { code?: number; text?: string } {
  if (typeof body !== 'object' || body === null) return {};
  const record = body as Record<string, unknown>;
  const status = typeof record.status === 'object' && record.status !== null ? record.status as Record<string, unknown> : {};
  const text = [status.error_message, record.error, record.message].find((value): value is string => typeof value === 'string');
  return { code: typeof status.error_code === 'number' ? status.error_code : undefined, text };
}
