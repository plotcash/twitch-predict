import type { PlotAccount } from './plot-account-client.js';
import type { IntentState, ShownBet } from './plot-intent-client.js';
import type { PlotReadMarket } from './plot-read-client.js';

/** `pending`: the bet is verified at confirmed commitment but not finalized; it is shown, never spendable. */
export type ShownPosition = PlotAccount['positions'][number] & { pending?: true };
export type ShownAccount = Omit<PlotAccount, 'positions'> & { positions: ShownPosition[] };

const units = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value);
const max = (a: bigint, b: bigint) => a > b ? a : b;

/** What the card shows before a bet: the viewer's stake in the market and the pool of the chosen option. */
export function shownBet(market: PlotReadMarket, account: PlotAccount, optionId: string): ShownBet {
  return {
    marketId: market.id,
    optionId,
    stakeBefore: account.positions.find(p => p.marketId === market.id)?.stake ?? '0',
    poolBefore: market.options.find(o => o.id === optionId)?.stake ?? '0',
  };
}

/**
 * Adds a bet the server verified at confirmed commitment to the markets and the account it was read from, so it shows
 * before it finalizes. Stake and pool use `max(read, before + amount)`, so a read that already has it never counts it twice.
 * It never touches the wallet, the balance or the read status: what shows here enables nothing.
 */
export function withPendingBet(markets: PlotReadMarket[], account: PlotAccount | null, intent: IntentState | null): { markets: PlotReadMarket[]; account: ShownAccount | null } {
  const unchanged = { markets, account };
  const shown = intent?.shown, parameters = intent?.request.parameters;
  if (!intent || !shown || intent.request.operation !== 'place_prediction' || !['submitted', 'confirmed'].includes(intent.stage)) return unchanged;
  // Saved on this device: anything malformed shows nothing rather than breaking the feed.
  if (!parameters || !units(parameters.amount) || !units(shown.stakeBefore) || !units(shown.poolBefore) || !Number.isInteger(parameters.option)) return unchanged;
  const market = markets.find(m => m.id === shown.marketId);
  if (!market) return unchanged;
  const amount = BigInt(parameters.amount);
  const shownMarket = { ...market, options: market.options.map(o => o.id === shown.optionId && o.stake !== null ? { ...o, stake: max(BigInt(o.stake), BigInt(shown.poolBefore) + amount).toString() } : o) };
  const pending = intent.stage === 'submitted' ? { pending: true as const } : {};
  const stake = BigInt(shown.stakeBefore) + amount;
  let shownAccount: ShownAccount | null = account;
  if (account) {
    const held = account.positions.some(p => p.marketId === market.id);
    shownAccount = {
      ...account,
      positions: held
        ? account.positions.map(p => p.marketId === market.id ? { ...p, stake: max(BigInt(p.stake), stake).toString(), ...pending } : p)
        : [...account.positions, { marketId: market.id, optionId: shown.optionId, optionIndex: parameters.option!, sequence: parameters.sequence ?? '0', stake: stake.toString(), payout: null, claimed: false, chainStatus: market.chainStatus ?? 'open', ...pending }],
    };
  }
  return { markets: markets.map(m => m === market ? shownMarket : m), account: shownAccount };
}
