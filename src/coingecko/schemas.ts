import { z } from 'zod';
import type { PoolStats, PricePoint } from '../trading/types.js';

const number = z.number().finite();
const decimal = z.union([z.string(), z.number()]).transform((value, ctx) => {
  const parsed = Number(value);
  if (value === '' || !Number.isFinite(parsed)) {
    ctx.addIssue({ code: 'custom', message: 'not a finite number' });
    return z.NEVER;
  }
  return parsed;
});
const nullableDecimal = decimal.nullish().transform(value => value ?? null);
const count = z.number().nullish().transform(value => value ?? 0);
const yesNoUnknown = z.string().nullish().transform((value): 'yes' | 'no' | 'unknown' => value === 'yes' || value === 'no' ? value : 'unknown');

export const simplePriceSchema = z.record(z.string(), z.object({
  usd: number,
  usd_24h_change: number.nullish(),
  last_updated_at: number.nullish(),
}));
export type SimplePrice = { price: number; change24hPct: number | null; lastUpdatedAt: number | null };

const seriesEntry = z.tuple([number, number]);
export const marketChartSchema = z.object({ prices: z.array(seriesEntry) }).transform(({ prices }): PricePoint[] =>
  prices.map(([at, price]) => ({ at, price, source: 'coingecko_market_chart' })));

export const coinMarketsSchema = z.array(z.object({
  id: z.string(),
  symbol: z.string(),
  name: z.string(),
  current_price: number.nullable(),
  market_cap: number.nullable(),
  market_cap_rank: number.nullable(),
  fully_diluted_valuation: number.nullish(),
  total_volume: number.nullable(),
  high_24h: number.nullish(),
  low_24h: number.nullish(),
  price_change_percentage_24h: number.nullish(),
  last_updated: z.string().nullish(),
})).transform(coins => coins.map(coin => ({
  id: coin.id,
  symbol: coin.symbol,
  name: coin.name,
  priceUsd: coin.current_price,
  marketCapUsd: coin.market_cap,
  marketCapRank: coin.market_cap_rank,
  fullyDilutedValuationUsd: coin.fully_diluted_valuation ?? null,
  volume24hUsd: coin.total_volume,
  high24hUsd: coin.high_24h ?? null,
  low24hUsd: coin.low_24h ?? null,
  change24hPct: coin.price_change_percentage_24h ?? null,
  lastUpdated: coin.last_updated ?? null,
})));
export type CoinMarket = z.output<typeof coinMarketsSchema>[number];

export const searchSchema = z.object({
  coins: z.array(z.object({
    id: z.string(),
    name: z.string(),
    symbol: z.string(),
    market_cap_rank: number.nullish(),
  })),
}).transform(({ coins }) => coins.map(coin => ({ id: coin.id, name: coin.name, symbol: coin.symbol, marketCapRank: coin.market_cap_rank ?? null })));
export type CoinSearchHit = z.output<typeof searchSchema>[number];

const tokenRef = z.object({ data: z.object({ id: z.string() }) });
const bucket = z.object({ buys: count, sells: count, buyers: count, sellers: count, unique_traders: count })
  .transform(({ unique_traders, ...rest }) => ({ ...rest, uniqueTraders: unique_traders }));
const volumeBucket = z.object({ m5: decimal, h1: decimal, h24: decimal });
const poolResource = z.object({
  attributes: z.object({
    address: z.string(),
    name: z.string(),
    pool_created_at: z.string().nullish(),
    base_token_price_usd: nullableDecimal,
    quote_token_price_usd: nullableDecimal,
    reserve_in_usd: decimal,
    volume_usd: volumeBucket,
    transactions: z.object({ m5: bucket, h1: bucket, h24: bucket }),
  }),
  relationships: z.object({
    base_token: tokenRef,
    quote_token: tokenRef,
    dex: tokenRef.optional(),
  }),
});
const stripNetwork = (id: string) => id.replace(/^solana_/, '');
const toPool = (resource: z.output<typeof poolResource>, tradedToken?: string): PoolStats => {
  const { attributes, relationships } = resource;
  const baseToken = stripNetwork(relationships.base_token.data.id), quoteToken = stripNetwork(relationships.quote_token.data.id);
  const tradedIsQuote = tradedToken !== undefined && tradedToken === quoteToken;
  return {
    address: attributes.address,
    name: attributes.name,
    dex: relationships.dex?.data.id ?? null,
    baseToken,
    quoteToken,
    priceUsd: tradedIsQuote ? attributes.quote_token_price_usd : attributes.base_token_price_usd,
    createdAt: attributes.pool_created_at ?? null,
    reserveInUsd: attributes.reserve_in_usd,
    volumeUsd: attributes.volume_usd,
    transactions: attributes.transactions,
  };
};

export const poolListSchema = (tradedToken?: string) => z.object({ data: z.array(poolResource) }).transform(({ data }) => data.map(pool => toPool(pool, tradedToken)));
export const poolSchema = z.object({ data: poolResource }).transform(({ data }) => toPool(data));

export const tokenSchema = z.object({
  data: z.object({
    attributes: z.object({
      address: z.string(),
      name: z.string(),
      symbol: z.string(),
      decimals: number.nullish(),
      coingecko_coin_id: z.string().nullish(),
      price_usd: nullableDecimal,
      fdv_usd: nullableDecimal,
      market_cap_usd: nullableDecimal,
      total_reserve_in_usd: nullableDecimal,
      volume_usd: z.object({ h24: nullableDecimal }).nullish(),
    }),
  }),
}).transform(({ data: { attributes: a } }) => ({
  address: a.address,
  name: a.name,
  symbol: a.symbol,
  decimals: a.decimals ?? null,
  coingeckoCoinId: a.coingecko_coin_id ?? null,
  priceUsd: a.price_usd,
  fdvUsd: a.fdv_usd,
  marketCapUsd: a.market_cap_usd,
  totalReserveUsd: a.total_reserve_in_usd,
  volume24hUsd: a.volume_usd?.h24 ?? null,
}));
export type OnchainToken = z.output<typeof tokenSchema>;

export const tokenInfoSchema = z.object({
  data: z.object({
    attributes: z.object({
      address: z.string(),
      name: z.string(),
      symbol: z.string(),
      coingecko_coin_id: z.string().nullish(),
      gt_score: number.nullish(),
      gt_verified: z.boolean().nullish(),
      mint_authority: yesNoUnknown,
      freeze_authority: yesNoUnknown,
      is_honeypot: yesNoUnknown,
      holders: z.object({ count: number.nullish(), distribution_percentage: z.object({ top_10: nullableDecimal.catch(null) }).nullish() }).nullish(),
    }),
  }),
}).transform(({ data: { attributes: a } }) => ({
  address: a.address,
  name: a.name,
  symbol: a.symbol,
  coingeckoCoinId: a.coingecko_coin_id ?? null,
  gtScore: a.gt_score ?? null,
  gtVerified: a.gt_verified ?? null,
  mintAuthority: a.mint_authority,
  freezeAuthority: a.freeze_authority,
  isHoneypot: a.is_honeypot,
  holders: a.holders?.count ?? null,
  top10HoldersPct: a.holders?.distribution_percentage?.top_10 ?? null,
}));
export type OnchainTokenInfo = z.output<typeof tokenInfoSchema>;

export const ohlcvSchema = z.object({
  data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.tuple([number, number, number, number, number, number])) }) }),
}).transform(({ data }) => data.attributes.ohlcv_list.map(([time, open, high, low, close, volume]) => ({ at: time * 1000, open, high, low, close, volume })));
export type OhlcvCandle = z.output<typeof ohlcvSchema>[number];

export const tradesSchema = z.object({
  data: z.array(z.object({
    attributes: z.object({
      tx_hash: z.string(),
      block_timestamp: z.string(),
      kind: z.enum(['buy', 'sell']),
      volume_in_usd: decimal,
      price_from_in_usd: nullableDecimal,
      price_to_in_usd: nullableDecimal,
    }),
  })),
}).transform(({ data }) => data.map(({ attributes: a }) => ({
  txHash: a.tx_hash,
  at: Date.parse(a.block_timestamp),
  kind: a.kind,
  volumeUsd: a.volume_in_usd,
  priceFromUsd: a.price_from_in_usd,
  priceToUsd: a.price_to_in_usd,
})).filter(trade => Number.isFinite(trade.at)));
export type PoolTrade = z.output<typeof tradesSchema>[number];
