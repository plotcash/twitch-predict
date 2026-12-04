import type { PlotAccount } from './plot-account-client.js';
import type { IntentState } from './plot-intent-client.js';
import type { PlotReadMarket } from './plot-read-client.js';
export function accountFinalized(account: PlotAccount | null): account is PlotAccount & {balance:string} { return !!account && account.readStatus === 'finalized' && account.balance !== null; }
/** Past its close time a market takes no bets, even before the worker locks it on-chain. */
export function marketPastClose(market: Pick<PlotReadMarket,'closesAt'>, now = Date.now()): boolean {
  const close = Date.parse(market.closesAt);
  return Number.isFinite(close) && close <= now;
}
export function predictionAvailable(account: PlotAccount | null, market: PlotReadMarket): boolean {
  return accountFinalized(account) && market.chainStatus === 'open' && market.twitchStatus === 'open' && !marketPastClose(market) && market.treasuryBps !== null && market.streamerBps !== null && market.options.every(o=>o.stake !== null && o.optionIndex !== null);
}
/** Signed and possibly sent: it blocks new operations until the server says how it ended. */
export function intentPending(intent: IntentState | null): intent is IntentState { return !!intent && ['submitting','submitted'].includes(intent.stage); }
export function intentFinished(intent: IntentState | null): boolean { return !!intent && ['confirmed','failed','expired_absent'].includes(intent.stage); }
