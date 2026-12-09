import type { CoinGeckoClient, CoinGeckoResult } from '../coingecko/client.js';
import type { CoinMarket, OnchainToken, OnchainTokenInfo } from '../coingecko/schemas.js';
import { formatCompactUsd, formatPercent } from '../trading/format.js';
import { moveStats } from '../trading/stats.js';
import type { PoolStats, PricePoint, TradingAsset } from '../trading/types.js';
import { TradingDataUnavailable } from './trading-channels.js';

export type TradingContextSource = Pick<CoinGeckoClient, 'coinMarket' | 'marketChartRange' | 'tokenPools' | 'pool' | 'token' | 'tokenInfo' | 'poolOhlcvMinute'>;

export type ContextTone = 'good' | 'neutral' | 'warn' | 'danger';
export type ContextDirection = 'buys' | 'sells' | 'balanced' | 'quiet' | 'up' | 'down' | 'flat';
/** A sentence for someone new to crypto. The text stands alone: the tone only adds an icon and a colour. */
export type ContextPhrase = { id: 'liquidity' | 'pressure' | 'safety'; tone: ContextTone; text: string; direction?: ContextDirection };

export type ContextOnchain = {
  mint: string;
  pool: string;
  poolName: string;
  dex: string | null;
  poolCreatedAt: string | null;
  poolReserveUsd: number;
  totalReserveUsd: number | null;
  buys1h: number;
  sells1h: number;
  uniqueTraders1h: number;
  gtScore: number | null;
  gtVerified: boolean | null;
  mintAuthority: 'yes' | 'no' | 'unknown' | null;
  freezeAuthority: 'yes' | 'no' | 'unknown' | null;
  isHoneypot: 'yes' | 'no' | 'unknown' | null;
  holders: number | null;
  top10HoldersPct: number | null;
};

export type ContextMoves = { text: string; windowMinutes: number; thresholdPct: number; frequency: number; samples: number; hours: number };

export type TradingContext = {
  asset: TradingAsset;
  fetchedAt: string;
  /** True when CoinGecko failed and this is the last good answer. */
  stale: boolean;
  priceUsd: number | null;
  change1hPct: number | null;
  change24hPct: number | null;
  sparkline: { from: number; to: number; prices: number[] } | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  marketCapRank: number | null;
  onchain: ContextOnchain | null;
  moves: ContextMoves | null;
  /** Liquidity, pressure and safety, in that order. */
  phrases: ContextPhrase[];
  /** Every safety check, worst first, for the detail sheet. */
  checks: ContextPhrase[];
  links: { coingecko: string | null; geckoterminal: string | null };
  attribution: { coingecko: true; geckoterminal: boolean };
  /** Blocks CoinGecko did not answer for. */
  missing: ('chart' | 'safety')[];
};

export const LIQUIDITY_USD = { easy: 1_000_000, small: 100_000, thin: 10_000 } as const;
export const COIN_VOLUME_USD = { easy: 10_000_000, active: 1_000_000 } as const;
/** From this share of buys (or sells) among the trades of the last hour, one side "dominates". */
export const PRESSURE_SHARE = 0.6;
export const MIN_PRESSURE_TRADES = 20;
export const FLAT_CHANGE_PCT = 0.2;
export const CONCENTRATION_PCT = 80;
export const NEW_POOL_MS = 24 * 3_600_000;
const COIN_RANK = { big: 100, medium: 1000 } as const;
const THRESHOLD_LADDER = [0.1, 0.25, 0.5, 1, 2, 5, 10];
const MOVE_WINDOW_MINUTES = 15;
const MIN_MOVE_SAMPLES = 12;
const MIN_MOVE_SPAN_MS = 3 * 3_600_000;
const SPARKLINE_POINTS = 96;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const POINT_TOLERANCE_MS = 10 * 60_000;

const titleCase = (value: string) => value.replace(/[-_]+/g, ' ').replace(/\b\p{L}/gu, letter => letter.toUpperCase());
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function liquidityPhrase(input: { reserveUsd: number; dex: string | null } | { volume24hUsd: number | null }): ContextPhrase {
  if ('reserveUsd' in input) {
    const where = input.dex ? `en ${titleCase(input.dex)}` : 'en el pool', amount = `${formatCompactUsd(input.reserveUsd)} ${where}`;
    if (input.reserveUsd >= LIQUIDITY_USD.easy) return { id: 'liquidity', tone: 'good', text: `Fácil de comprar y vender: ${amount}` };
    if (input.reserveUsd >= LIQUIDITY_USD.small) return { id: 'liquidity', tone: 'neutral', text: `Se puede comprar y vender, pero con montos chicos: ${amount}` };
    if (input.reserveUsd >= LIQUIDITY_USD.thin) return { id: 'liquidity', tone: 'warn', text: `Poca liquidez: una compra grande mueve el precio (${amount})` };
    return { id: 'liquidity', tone: 'danger', text: `Casi sin liquidez: cuesta vender aunque el precio se vea bien (${amount})` };
  }
  const volume = input.volume24hUsd;
  if (volume === null) return { id: 'liquidity', tone: 'neutral', text: 'No hay datos de volumen ahora' };
  if (volume >= COIN_VOLUME_USD.easy) return { id: 'liquidity', tone: 'good', text: `Fácil de comprar y vender: se operan ${formatCompactUsd(volume)} por día` };
  if (volume >= COIN_VOLUME_USD.active) return { id: 'liquidity', tone: 'neutral', text: `Se opera bastante: ${formatCompactUsd(volume)} por día` };
  return { id: 'liquidity', tone: 'warn', text: `Poco movimiento: se operan solo ${formatCompactUsd(volume)} por día` };
}

export function pressurePhrase(input: { buys: number; sells: number } | { change1hPct: number | null }): ContextPhrase {
  if ('buys' in input) {
    const { buys, sells } = input, total = buys + sells;
    if (total < MIN_PRESSURE_TRADES) return { id: 'pressure', tone: 'neutral', direction: 'quiet', text: `Última hora: casi no hubo operaciones (${plural(total, 'operación', 'operaciones')})` };
    if (buys / total >= PRESSURE_SHARE) return { id: 'pressure', tone: 'neutral', direction: 'buys', text: `Última hora: más compras que ventas (${buys} contra ${sells})` };
    if (sells / total >= PRESSURE_SHARE) return { id: 'pressure', tone: 'neutral', direction: 'sells', text: `Última hora: más ventas que compras (${sells} contra ${buys})` };
    return { id: 'pressure', tone: 'neutral', direction: 'balanced', text: `Última hora: compras y ventas parejas (${buys} y ${sells})` };
  }
  const change = input.change1hPct;
  if (change === null) return { id: 'pressure', tone: 'neutral', direction: 'quiet', text: 'Última hora: no hay datos del precio' };
  if (Math.abs(change) < FLAT_CHANGE_PCT) return { id: 'pressure', tone: 'neutral', direction: 'flat', text: `Última hora: el precio casi no se movió (${formatPercent(change)})` };
  return { id: 'pressure', tone: 'neutral', direction: change > 0 ? 'up' : 'down', text: `Última hora: el precio ${change > 0 ? 'subió' : 'bajó'} ${formatPercent(change)}` };
}

export type SafetyInput = Pick<ContextOnchain, 'mintAuthority' | 'freezeAuthority' | 'isHoneypot' | 'top10HoldersPct' | 'poolCreatedAt'> & { now: number };

/** Every check that applies, worst first. The first one is the line the card shows. */
export function tokenSafetyChecks(input: SafetyInput): ContextPhrase[] {
  const checks: ContextPhrase[] = [];
  const add = (tone: ContextTone, text: string) => checks.push({ id: 'safety', tone, text });
  if (input.isHoneypot === 'yes') add('danger', 'Peligro: parece una trampa, puede que no puedas vender');
  if (input.mintAuthority === 'yes' && input.freezeAuthority === 'yes') add('warn', 'Ojo: el creador todavía puede emitir más tokens y congelar cuentas');
  else if (input.mintAuthority === 'yes') add('warn', 'Ojo: el creador todavía puede emitir más tokens');
  else if (input.freezeAuthority === 'yes') add('warn', 'Ojo: el creador puede congelar cuentas y bloquear ventas');
  if (input.top10HoldersPct !== null && input.top10HoldersPct >= CONCENTRATION_PCT) add('warn', `Ojo: 10 billeteras tienen el ${Math.round(input.top10HoldersPct)}% de los tokens`);
  const created = input.poolCreatedAt ? Date.parse(input.poolCreatedAt) : NaN;
  if (Number.isFinite(created) && input.now - created < NEW_POOL_MS) {
    const hours = Math.max(1, Math.floor((input.now - created) / HOUR_MS));
    add('warn', `Ojo: el pool tiene solo ${plural(hours, 'hora', 'horas')}, es muy nuevo`);
  }
  if (input.mintAuthority === 'unknown') add('neutral', 'No pudimos confirmar si el creador puede emitir más tokens');
  if (input.freezeAuthority === 'unknown') add('neutral', 'No pudimos confirmar si el creador puede congelar cuentas');
  if (!checks.length) add('good', 'Sin señales de alarma: el creador no puede emitir más tokens ni congelar cuentas');
  const order: ContextTone[] = ['danger', 'warn', 'neutral', 'good'];
  return checks.sort((a, b) => order.indexOf(a.tone) - order.indexOf(b.tone));
}

export function coinSafetyPhrase(rank: number | null): ContextPhrase {
  if (rank === null) return { id: 'safety', tone: 'warn', text: 'Ojo: no figura en el ranking de CoinGecko, es una moneda muy chica o nueva' };
  if (rank <= COIN_RANK.big) return { id: 'safety', tone: 'good', text: `Moneda grande: puesto ${rank} por valor de mercado` };
  if (rank <= COIN_RANK.medium) return { id: 'safety', tone: 'neutral', text: `Moneda mediana: puesto ${rank} por valor de mercado` };
  return { id: 'safety', tone: 'warn', text: `Ojo: moneda chica, puesto ${rank} por valor de mercado. El precio puede moverse mucho` };
}

/** How often the price moved by a round percentage over a 15-minute window. A fact about the last day, never advice. */
export function movesSummary(series: PricePoint[], symbol: string): ContextMoves | null {
  const span = series.length > 1 ? series[series.length - 1].at - series[0].at : 0;
  if (span < MIN_MOVE_SPAN_MS) return null;
  const stats = moveStats(series, MOVE_WINDOW_MINUTES, THRESHOLD_LADDER);
  if (stats.samples < MIN_MOVE_SAMPLES) return null;
  const candidates = stats.atLeast.filter((entry): entry is { thresholdPct: number; frequency: number } => entry.frequency !== null);
  const best = candidates.reduce((chosen, entry) => Math.abs(entry.frequency - 0.5) <= Math.abs(chosen.frequency - 0.5) ? entry : chosen);
  const hours = Math.min(24, Math.round(span / HOUR_MS)), tenths = Math.round(best.frequency * 10);
  const windows = tenths === 0 ? 'en menos de 1 de cada 10 ventanas' : tenths === 10 ? 'en casi todas las ventanas' : `en ${tenths} de cada 10 ventanas`;
  return {
    text: `En las últimas ${hours} h, ${symbol} se movió más de ${best.thresholdPct}% en ${MOVE_WINDOW_MINUTES} min ${windows}`,
    windowMinutes: MOVE_WINDOW_MINUTES, thresholdPct: best.thresholdPct, frequency: best.frequency, samples: stats.samples, hours,
  };
}

const changeSince = (series: PricePoint[], price: number | null, ago: number, now: number): number | null => {
  if (price === null || !series.length) return null;
  const target = now - ago;
  const start = series.reduce((nearest, point) => Math.abs(point.at - target) < Math.abs(nearest.at - target) ? point : nearest);
  return Math.abs(start.at - target) <= POINT_TOLERANCE_MS && start.price > 0 ? ((price - start.price) / start.price) * 100 : null;
};

function sparkline(series: PricePoint[]): TradingContext['sparkline'] {
  if (series.length < 2) return null;
  const step = Math.max(1, Math.ceil(series.length / SPARKLINE_POINTS));
  const sampled = series.filter((_, index) => (series.length - 1 - index) % step === 0);
  return { from: sampled[0].at, to: sampled[sampled.length - 1].at, prices: sampled.map(point => point.price) };
}

const failure = (result: Extract<CoinGeckoResult<unknown>, { ok: false }>) => new TradingDataUnavailable(result.reason, result.retryAfterMs);
const orNull = <T>(result: CoinGeckoResult<T>) => (result.ok ? result.data : null);
const coinLink = (id: string) => `https://www.coingecko.com/en/coins/${encodeURIComponent(id)}`;

export type TradingContextOptions = { now?: () => number; ttlMs?: number; staleMs?: number; maxEntries?: number };

/**
 * What the viewer sees on the channel page: the data of the asset a channel is watching, in plain words.
 * One answer per asset, shared by every viewer and every channel, so the viewers never multiply the calls to CoinGecko.
 * It reads only; the key never leaves CoinGeckoClient.
 */
export class TradingContextService {
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly staleMs: number;
  private readonly maxEntries: number;
  private readonly entries = new Map<string, { at: number; context: TradingContext }>();
  private readonly inflight = new Map<string, Promise<TradingContext>>();

  constructor(private readonly source: TradingContextSource, options: TradingContextOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 45_000;
    this.staleMs = options.staleMs ?? 10 * 60_000;
    this.maxEntries = options.maxEntries ?? 200;
  }

  async get(asset: TradingAsset): Promise<TradingContext> {
    const key = asset.kind === 'coin' ? `coin:${asset.coingeckoId}` : `token:${asset.mint}:${asset.pool}`;
    const hit = this.entries.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return structuredClone(hit.context);
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.build(asset).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    try {
      const context = await pending;
      this.remember(key, context);
      return structuredClone(context);
    } catch (error) {
      if (hit && this.now() - hit.at < this.staleMs) return { ...structuredClone(hit.context), stale: true };
      throw error;
    }
  }

  private remember(key: string, context: TradingContext) {
    this.entries.delete(key);
    this.entries.set(key, { at: this.now(), context });
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) break;
      this.entries.delete(oldest);
    }
  }

  private build(asset: TradingAsset): Promise<TradingContext> {
    return asset.kind === 'coin' ? this.coin(asset) : this.token(asset);
  }

  private async coin(asset: Extract<TradingAsset, { kind: 'coin' }>): Promise<TradingContext> {
    const now = this.now();
    const [market, chart] = await Promise.all([this.source.coinMarket(asset.coingeckoId), this.source.marketChartRange(asset.coingeckoId, now - DAY_MS, now)]);
    if (!market.ok) throw failure(market);
    const coin: CoinMarket = market.data, series = orNull(chart) ?? [];
    const priceUsd = coin.priceUsd, change1hPct = changeSince(series, priceUsd, HOUR_MS, now);
    const change24hPct = coin.change24hPct ?? changeSince(series, priceUsd, DAY_MS, now);
    return {
      asset, fetchedAt: new Date(now).toISOString(), stale: false,
      priceUsd, change1hPct, change24hPct,
      sparkline: sparkline(series),
      volume24hUsd: coin.volume24hUsd, marketCapUsd: coin.marketCapUsd, marketCapRank: coin.marketCapRank,
      onchain: null,
      moves: movesSummary(series, asset.symbol),
      phrases: [liquidityPhrase({ volume24hUsd: coin.volume24hUsd }), pressurePhrase({ change1hPct }), coinSafetyPhrase(coin.marketCapRank)],
      checks: [],
      links: { coingecko: coinLink(asset.coingeckoId), geckoterminal: null },
      attribution: { coingecko: true, geckoterminal: false },
      missing: chart.ok ? [] : ['chart'],
    };
  }

  private async token(asset: Extract<TradingAsset, { kind: 'solana_token' }>): Promise<TradingContext> {
    const now = this.now();
    const [pools, token, info, candles] = await Promise.all([
      this.source.tokenPools(asset.mint), this.source.token(asset.mint), this.source.tokenInfo(asset.mint),
      this.source.poolOhlcvMinute(asset.pool, { aggregate: 5, limit: 288, token: asset.mint }),
    ]);
    let pool: PoolStats | undefined = pools.ok ? pools.data.find(entry => entry.address === asset.pool) : undefined;
    if (!pool) {
      const single = await this.source.pool(asset.pool);
      if (!single.ok) throw failure(pools.ok ? single : pools);
      pool = single.data;
    }
    const detail: OnchainToken | null = orNull(token), safety: OnchainTokenInfo | null = orNull(info);
    const series: PricePoint[] = candles.ok
      ? [...candles.data].sort((a, b) => a.at - b.at).map(candle => ({ at: candle.at + 300_000, price: candle.close, source: 'onchain_pool_ohlcv' as const })).filter(point => point.at <= now + 300_000)
      : [];
    const priceUsd = (pools.ok ? pool.priceUsd : null) ?? series[series.length - 1]?.price ?? detail?.priceUsd ?? null;
    const change1hPct = changeSince(series, priceUsd, HOUR_MS, now);
    const first = series[0];
    const change24hPct = priceUsd !== null && first && first.price > 0 && now - first.at >= 22 * HOUR_MS ? ((priceUsd - first.price) / first.price) * 100 : null;
    const h1 = pool.transactions.h1;
    const onchain: ContextOnchain = {
      mint: asset.mint, pool: pool.address, poolName: pool.name, dex: pool.dex, poolCreatedAt: pool.createdAt,
      poolReserveUsd: pool.reserveInUsd, totalReserveUsd: detail?.totalReserveUsd ?? null,
      buys1h: h1.buys, sells1h: h1.sells, uniqueTraders1h: h1.uniqueTraders,
      gtScore: safety?.gtScore ?? null, gtVerified: safety?.gtVerified ?? null,
      mintAuthority: safety?.mintAuthority ?? null, freezeAuthority: safety?.freezeAuthority ?? null, isHoneypot: safety?.isHoneypot ?? null,
      holders: safety?.holders ?? null, top10HoldersPct: safety?.top10HoldersPct ?? null,
    };
    const checks: ContextPhrase[] = safety
      ? tokenSafetyChecks({ ...onchain, now })
      : [{ id: 'safety', tone: 'neutral', text: 'No pudimos revisar la seguridad del token ahora' }];
    const coinId = safety?.coingeckoCoinId ?? detail?.coingeckoCoinId ?? null;
    const missing: TradingContext['missing'] = [...(candles.ok ? [] : ['chart' as const]), ...(info.ok ? [] : ['safety' as const])];
    return {
      asset, fetchedAt: new Date(now).toISOString(), stale: false,
      priceUsd, change1hPct, change24hPct,
      sparkline: sparkline(series),
      volume24hUsd: detail?.volume24hUsd ?? pool.volumeUsd.h24, marketCapUsd: detail?.marketCapUsd ?? detail?.fdvUsd ?? null, marketCapRank: null,
      onchain,
      moves: movesSummary(series, asset.symbol),
      phrases: [liquidityPhrase({ reserveUsd: pool.reserveInUsd, dex: pool.dex }), pressurePhrase({ buys: h1.buys, sells: h1.sells }), checks[0]],
      checks,
      links: { coingecko: coinId ? coinLink(coinId) : null, geckoterminal: `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(pool.address)}` },
      attribution: { coingecko: true, geckoterminal: true },
      missing,
    };
  }
}
