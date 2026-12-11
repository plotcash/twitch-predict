import { CoinGeckoClient, type CoinGeckoRequest } from '../coingecko/client.js';
import { FIVE_MINUTES_MS, alignToFiveMinutes, moveStats, pickConfirmedPool } from '../trading/stats.js';
import type { PricePoint, TradingAsset, TradingDataSource, TradingRule, TradingTemplate } from '../trading/types.js';
import { TwitchStream } from '../twitch-stream.js';
import { registerOperatorMarket } from './create-market.js';
import type { Database } from './database.js';
import { describeError, lolMarketWallet } from './lol-creation.js';
import { TradingChannels, type TradingChannel } from './trading-channels.js';
import { DATA_DELAY_MS, TradingResolution, roundChange } from './trading-resolution.js';
import type { TradingBudget } from './trading-budget.js';

const MINUTE_MS = 60_000;
/** CoinGecko serves 5-minute points only for ranges inside the last day; 10 minutes of margin keep the series there. */
const SERIES_MS = 24 * 60 * MINUTE_MS - 10 * MINUTE_MS;
/** Older than this, the asset is not trading enough (or the source is behind) to open a market on it. */
const STALE_SERIES_MS = 30 * MINUTE_MS;
/** At least 2 hours of 5-minute points before a median or an average means anything. */
const MIN_SAMPLES = 24;
/** A channel that could not open a market is not looked at again for this long. */
const RETRY_MS = MINUTE_MS;
const MAX_SYMBOL = 12;
export const DEFAULT_MOMENTUM_MULTIPLE = 3;

/** A 5-minute point of the last day; `volume` (USD) only comes with pool candles. */
export type SeriesPoint = PricePoint & { volume?: number };
export type RecentSeries = { ok: true; points: SeriesPoint[]; request: CoinGeckoRequest; fetchedAt: string } | { ok: false; reason: string; request: CoinGeckoRequest };

export type MomentumTrigger = { changePct: number; direction: 'up' | 'down'; by: 'change' | 'volume'; ratio: number; multiple: number; at: number };

export type TradingMarketPlan = {
  template: TradingTemplate;
  rule: TradingRule;
  threshold: number | null;
  title: string;
  options: [string, string];
  closesAt: number;
  window: { start: number; end: number };
  context: Record<string, unknown>;
};

export const dataSourceOf = (asset: TradingAsset): TradingDataSource => (asset.kind === 'coin' ? 'coingecko_market_chart' : 'onchain_pool_ohlcv');

/**
 * Bets close at `closesAt`; the window starts on the first multiple of 5 minutes UTC at least one minute
 * later, so no price used to resolve the market (not even the candle ending at the start) is known while
 * bets are open.
 */
export function observationWindow(closesAt: number, windowMinutes: number) {
  const start = alignToFiveMinutes(closesAt + MINUTE_MS, 'ceil');
  return { start, end: start + windowMinutes * MINUTE_MS };
}

const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const percent = (value: number) => `${Math.abs(value).toFixed(2)}%`;
const symbolOf = (asset: TradingAsset) => asset.symbol.trim().toUpperCase().slice(0, MAX_SYMBOL) || 'the asset';
const sorted = (points: SeriesPoint[]) => [...points].filter(point => Number.isFinite(point.price) && point.price > 0).sort((a, b) => a.at - b.at);
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Momentum fires when the last 5-minute change, or the last 5-minute volume (pools only), beats `multiple`
 * times its average over the series. The last point must be fresh and the change not flat.
 */
export function momentumTrigger(points: SeriesPoint[], multiple: number, now: number): MomentumTrigger | null {
  const series = sorted(points), last = series.at(-1);
  if (!last || now - last.at > 15 * MINUTE_MS) return null;
  const byTime = new Map(series.map(point => [point.at, point]));
  const previous = byTime.get(last.at - FIVE_MINUTES_MS);
  if (!previous) return null;
  const changePct = roundChange(previous.price, last.price);
  if (changePct === 0) return null;
  const history = series.filter(point => point.at < last.at);
  const changes = history.flatMap(point => {
    const before = byTime.get(point.at - FIVE_MINUTES_MS);
    return before ? [Math.abs(roundChange(before.price, point.price))] : [];
  });
  const direction = changePct > 0 ? 'up' : 'down';
  if (changes.length >= MIN_SAMPLES) {
    const usual = mean(changes);
    if (usual > 0 && Math.abs(changePct) > multiple * usual) return { changePct, direction, by: 'change', ratio: Math.round(Math.abs(changePct) / usual * 100) / 100, multiple, at: last.at };
  }
  const volumes = history.flatMap(point => (point.volume !== undefined && Number.isFinite(point.volume) ? [point.volume] : []));
  if (last.volume !== undefined && volumes.length >= MIN_SAMPLES) {
    const usual = mean(volumes);
    if (usual > 0 && last.volume > multiple * usual) return { changePct, direction, by: 'volume', ratio: Math.round(last.volume / usual * 100) / 100, multiple, at: last.at };
  }
  return null;
}

/**
 * What the next market of a channel asks, or why there is none. Momentum goes first when it fires; the
 * regular templates (direction, move) take turns after `lastTemplate`. Move's threshold is the median
 * |change| of windows as long as this one over the series, rounded to 2 decimals, so it stays near 50/50.
 */
export function planTradingMarket(input: {
  asset: TradingAsset; templates: TradingTemplate[]; windowMinutes: number; betSeconds: number;
  series: SeriesPoint[]; lastTemplate: TradingTemplate | null; now: number; momentumMultiple: number;
}): TradingMarketPlan | { skip: 'no_trigger' | 'no_move_stats' } {
  const { asset, templates, windowMinutes, betSeconds, series, now } = input;
  const closesAt = now + betSeconds * 1000, window = observationWindow(closesAt, windowMinutes);
  const symbol = symbolOf(asset), from = hhmm(window.start), to = hhmm(window.end);
  const up = { rule: 'close_above_open' as const, options: ['Yes, higher', 'No, same or lower'] as [string, string] };
  const base = { closesAt, window, threshold: null };
  if (templates.includes('momentum')) {
    const trigger = momentumTrigger(series, input.momentumMultiple, now);
    if (trigger) {
      const moved = `${symbol} ${trigger.direction === 'up' ? 'rose' : 'fell'} ${percent(trigger.changePct)} in 5 min${trigger.by === 'volume' ? ` on ${trigger.ratio.toFixed(1)}× its usual volume` : ''}.`;
      const side = trigger.direction === 'up' ? up : { rule: 'close_below_open' as const, options: ['Yes, lower', 'No, same or higher'] as [string, string] };
      return {
        ...base, ...side, template: 'momentum', context: { momentum: trigger },
        title: `${moved} Will it close ${trigger.direction === 'up' ? 'above' : 'below'} its ${from} UTC price at ${to} UTC?`,
      };
    }
  }
  const regular = (['direction', 'move'] as const).filter(template => templates.includes(template));
  if (!regular.length) return { skip: 'no_trigger' };
  const next = regular[(regular.indexOf(input.lastTemplate as 'direction' | 'move') + 1) % regular.length];
  const direction = (): TradingMarketPlan => ({ ...base, ...up, template: 'direction', context: {}, title: `Will ${symbol} close above its ${from} UTC price at ${to} UTC?` });
  if (next === 'direction') return direction();
  const stats = moveStats(sorted(series), windowMinutes);
  const threshold = stats.medianAbsMovePct === null ? null : Math.round(stats.medianAbsMovePct * 100) / 100;
  if (stats.samples < MIN_SAMPLES || threshold === null || threshold < 0.01) return regular.includes('direction') ? direction() : { skip: 'no_move_stats' };
  const y = percent(threshold);
  return {
    ...base, template: 'move', rule: 'abs_change_at_least_threshold', threshold,
    title: `Will ${symbol} move ${y} or more (up or down) between ${from} and ${to} UTC?`,
    options: [`Yes, ${y} or more`, `No, less than ${y}`],
    context: { moveStats: { windowMinutes, samples: stats.samples, medianAbsMovePct: stats.medianAbsMovePct } },
  };
}

export type TradingCreationSources = {
  coingecko: Pick<CoinGeckoClient, 'marketChartRange' | 'poolOhlcvMinute' | 'token' | 'tokenPools' | 'requestUrl' | 'plan'>;
  stream: Pick<TwitchStream, 'info'>;
};

/** The last day of 5-minute prices: CoinGecko's aggregated series for a coin, the reference pool's 5-minute candles for a token. */
export async function fetchRecentSeries(sources: Pick<TradingCreationSources, 'coingecko'>, asset: TradingAsset, now: number): Promise<RecentSeries> {
  const to = alignToFiveMinutes(now);
  if (asset.kind === 'coin') {
    const result = await sources.coingecko.marketChartRange(asset.coingeckoId, to - SERIES_MS, to);
    return result.ok ? { ok: true, points: result.data, request: result.request, fetchedAt: result.fetchedAt } : { ok: false, reason: result.reason, request: result.request };
  }
  const result = await sources.coingecko.poolOhlcvMinute(asset.pool, { aggregate: 5, beforeTimestamp: to / 1000, limit: Math.floor(SERIES_MS / FIVE_MINUTES_MS), token: asset.mint });
  if (!result.ok) return { ok: false, reason: result.reason, request: result.request };
  const points = result.data.map(candle => ({ at: candle.at + FIVE_MINUTES_MS, price: candle.close, volume: candle.volume, source: 'onchain_pool_ohlcv' as const }));
  return { ok: true, points, request: result.request, fetchedAt: result.fetchedAt };
}

export type TradingCreationStatus =
  | 'disabled' | 'market_open' | 'cadence' | 'operator_wallet_unavailable' | 'not_live' | 'twitch_channel_changed' | 'stale_data'
  | 'no_trigger' | 'no_move_stats' | 'changed' | 'stopped' | 'upstream_unavailable' | 'listed_token' | 'unsafe_reference_pool' | 'pending_chain';

type Latest = { open: number; template: TradingTemplate | null; opened_at: Date | null };

/**
 * Opens automatic trading markets: one at a time per channel, at most one per cadence, only while the
 * stream is live and `autoOpen` is on with an asset set. Each market is registered with
 * `registerOperatorMarket` under a deterministic intent (`trading:<login>:<window_start>:<template>`) and
 * gets its `trading_market_resolution` row in the same transaction; `TradingResolution` decides it later.
 */
export class TradingCreation {
  private readonly channels: Pick<TradingChannels, 'autoOpenChannels'>;
  private readonly sources: TradingCreationSources;
  private readonly now: () => number;
  private readonly momentumMultiple: number;
  private readonly retryAt = new Map<string, number>();
  private readonly logged = new Map<string, string>();

  constructor(private readonly database: Database, private readonly options: {
    channels?: Pick<TradingChannels, 'autoOpenChannels'>; sources?: Partial<TradingCreationSources>;
    operatorWallet?: string; providerId?: string; now?: () => number; momentumMultiple?: number;
  } = {}) {
    this.channels = options.channels ?? new TradingChannels(database);
    this.sources = { coingecko: options.sources?.coingecko ?? new CoinGeckoClient(), stream: options.sources?.stream ?? new TwitchStream() };
    this.now = options.now ?? Date.now;
    this.momentumMultiple = options.momentumMultiple ?? DEFAULT_MOMENTUM_MULTIPLE;
  }

  async tick(canRun: () => Promise<boolean>) {
    for (const channel of await this.channels.autoOpenChannels()) {
      if (!await canRun()) return;
      if ((this.retryAt.get(channel.login) ?? 0) > this.now()) continue;
      try {
        const result = await this.create(channel, canRun);
        if (result.status !== 'pending_chain') this.retryAt.set(channel.login, this.now() + RETRY_MS);
        if (result.status === 'upstream_unavailable') this.logOnce(channel.login, `upstream:${result.source}:${result.reason}`, { event: 'trading_market_creation_upstream_unavailable', channel: channel.login, source: result.source, reason: result.reason });
        else this.logged.delete(channel.login);
      } catch (error) {
        this.retryAt.set(channel.login, this.now() + RETRY_MS);
        const cause = describeError(error);
        this.logOnce(channel.login, `${cause.errorType}:${cause.message}`, { event: 'trading_market_creation_failed', channel: channel.login, ...cause });
      }
    }
  }

  async create(channel: TradingChannel, canRun: () => Promise<boolean> = async () => true): Promise<{ status: TradingCreationStatus; prediction?: string; source?: 'twitch' | 'coingecko'; reason?: string }> {
    const { asset, settings, twitchId, login } = channel;
    if (!asset || !settings.autoOpen || !twitchId) return { status: 'disabled' };
    const gate = await this.gate(login, twitchId, settings.cadenceMinutes);
    if (gate.status) return { status: gate.status };
    const wallet = this.options.operatorWallet;
    if (!wallet) return { status: 'operator_wallet_unavailable' };
    let stream;
    try { stream = await this.sources.stream.info(login); } catch (error) { return { status: 'upstream_unavailable', source: 'twitch', reason: describeError(error).message }; }
    if (!stream.live) return { status: 'not_live' };
    if (stream.id !== twitchId) return { status: 'twitch_channel_changed' };
    let reference: Record<string, unknown> = {};
    if (asset.kind === 'solana_token') {
      const check = await this.checkReferencePool(asset);
      if ('status' in check) return check;
      reference = { reference: check };
    }
    const series = await fetchRecentSeries(this.sources, asset, this.now());
    if (!series.ok) return { status: 'upstream_unavailable', source: 'coingecko', reason: series.reason };
    const lastPoint = Math.max(-Infinity, ...series.points.map(point => point.at));
    if (this.now() - lastPoint > STALE_SERIES_MS) return { status: 'stale_data' };
    const now = this.now();
    const plan = planTradingMarket({ asset, templates: settings.templates, windowMinutes: settings.windowMinutes, betSeconds: settings.betSeconds, series: series.points, lastTemplate: gate.latest.template, now, momentumMultiple: this.momentumMultiple });
    if ('skip' in plan) return { status: plan.skip };
    if (!await canRun()) return { status: 'stopped' };
    const owner = { id: twitchId, login, displayName: stream.displayName?.trim().slice(0, 80) || channel.displayName };
    return this.database.transaction(async () => {
      await this.database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['trading-market', this.database.namespace, login])]);
      const again = await this.gate(login, twitchId, settings.cadenceMinutes);
      if (again.status || again.latest.opened_at?.getTime() !== gate.latest.opened_at?.getTime()) return { status: again.status ?? 'changed' };
      const input = { title: plan.title, options: plan.options, durationSeconds: settings.betSeconds, intentId: `trading:${login}:${plan.window.start}:${plan.template}` };
      const prediction = await registerOperatorMarket(this.database, owner, wallet, input, now, this.options.providerId ?? 'solana-devnet');
      // The reference is due once the source can have the window's start point: the first pass after that reads it.
      const dataDelay = DATA_DELAY_MS[dataSourceOf(asset)];
      await this.database.query(`INSERT INTO plot_private.trading_market_resolution(namespace,broadcaster,prediction,login,asset,template,rule,window_start,window_end,threshold,data_source,context,opened_at,reference_due_at)
       VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14) ON CONFLICT DO NOTHING`,
      [this.database.namespace, twitchId, prediction, login, JSON.stringify(asset), plan.template, plan.rule, new Date(plan.window.start), new Date(plan.window.end), plan.threshold,
        dataSourceOf(asset), JSON.stringify({ ...plan.context, ...reference, series: { request: series.request, fetchedAt: series.fetchedAt, lastPointAt: lastPoint } }), new Date(now), new Date(plan.window.start + dataDelay)]);
      return { status: 'pending_chain' as const, prediction };
    });
  }

  /**
   * A saved token is checked again before each market: CoinGecko may have listed it since (then its markets
   * must use the coin and its aggregated price, so the channel has to pick it again), and its pool must still
   * be one that another active pool confirms within 1%.
   */
  private async checkReferencePool(asset: Extract<TradingAsset, { kind: 'solana_token' }>): Promise<{ status: TradingCreationStatus; source?: 'coingecko'; reason?: string } | { pool: string; priceUsd: number | null; confirmed: string[] }> {
    const [token, pools] = await Promise.all([this.sources.coingecko.token(asset.mint), this.sources.coingecko.tokenPools(asset.mint)]);
    if (!token.ok) return { status: 'upstream_unavailable', source: 'coingecko', reason: token.reason };
    if (token.data.coingeckoCoinId) return { status: 'listed_token' };
    if (!pools.ok) return { status: 'upstream_unavailable', source: 'coingecko', reason: pools.reason };
    const pick = pickConfirmedPool(pools.data);
    if (!pick.ok || !pick.confirmed?.includes(asset.pool)) return { status: 'unsafe_reference_pool' };
    return { pool: asset.pool, priceUsd: pools.data.find(pool => pool.address === asset.pool)!.priceUsd, confirmed: pick.confirmed };
  }

  /** At most one open trading market per channel, and the next one only a cadence after the last one opened. */
  private async gate(login: string, twitchId: string, cadenceMinutes: number): Promise<{ status?: 'market_open' | 'cadence'; latest: Latest }> {
    const { rows } = await this.database.query<Latest>(`SELECT
      (SELECT count(*)::int FROM plot_private.trading_market_resolution r JOIN plot_private.plot_twitch_markets m USING(namespace,broadcaster,prediction)
       WHERE r.namespace=$1 AND (r.login=$2 OR r.broadcaster=$3) AND m.phase IN ('open','locked') AND m.chain_settled_at IS NULL) AS open,
      latest.template,latest.opened_at
     FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT template,opened_at FROM plot_private.trading_market_resolution
       WHERE namespace=$1 AND (login=$2 OR broadcaster=$3) ORDER BY opened_at DESC LIMIT 1) latest ON true`, [this.database.namespace, login, twitchId]);
    const latest = rows[0];
    if (latest.open > 0) return { status: 'market_open', latest };
    if (latest.opened_at && this.now() < latest.opened_at.getTime() + cadenceMinutes * MINUTE_MS) return { status: 'cadence', latest };
    return { latest };
  }

  private logOnce(login: string, key: string, entry: Record<string, unknown>) {
    if (this.logged.get(login) === key) return;
    this.logged.set(login, key);
    console.warn(JSON.stringify(entry));
  }
}

/**
 * The two trading loops for the worker, or none while `PLOT_TRADING_ENABLED` is not 'true': with the flag
 * off nothing is constructed and CoinGecko is never called. Both loops share one CoinGecko client, so they
 * share its rate limit.
 */
export function tradingWorkers(env: NodeJS.ProcessEnv, database: Database, options: { providerId: string; coingecko?: TradingCreationSources['coingecko']; stream?: TradingCreationSources['stream']; budget?: TradingBudget }) {
  if (env.PLOT_TRADING_ENABLED !== 'true') return [];
  const coingecko = options.coingecko ?? new CoinGeckoClient();
  const multiple = Number(env.PLOT_TRADING_MOMENTUM_MULTIPLE);
  const creation = new TradingCreation(database, {
    sources: { coingecko, ...(options.stream ? { stream: options.stream } : {}) }, operatorWallet: lolMarketWallet(env), providerId: options.providerId,
    momentumMultiple: Number.isFinite(multiple) && multiple > 1 ? multiple : DEFAULT_MOMENTUM_MULTIPLE,
  });
  const resolution = new TradingResolution(database, { coingecko }, options.budget ? { budget: options.budget } : {});
  return [
    { name: 'trading-creation-worker', tick: (canRun: () => Promise<boolean>) => creation.tick(canRun) },
    { name: 'trading-resolution-worker', tick: (canRun: () => Promise<boolean>) => resolution.tick(canRun) },
  ];
}
