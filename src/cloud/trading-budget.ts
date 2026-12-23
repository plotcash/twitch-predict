/**
 * The trading worker's calls to CoinGecko share one quota per process: a sliding minute of `rpm` sent calls, and
 * every attempt that reaches the network counts (a 429 or a 5xx uses the quota exactly like a 200). The minute is
 * spent in three tiers:
 *
 * - `resolve` (deciding a market whose window is over) and `main` (creation, context, chat) are required work;
 * - `optional` (the reference price of #202) is read only with what is left of the minute, never from a place the
 *   required work may need, and never while CoinGecko's limit or a server error is being waited out.
 *
 * A call refused locally (CoinGecko's own limit in the client, the budget's minute full, a wait) never reached the
 * network and gives its place straight back. Every call is identified by the place it took, so a refusal never
 * frees another call's place.
 *
 * Only the worker uses this. The web app has its own client and its own quota, and CoinGecko provides no shared
 * counter, so no budget is promised across processes.
 */
export type TradingCallKind = 'resolve' | 'main' | 'optional';

export type TradingBudget = {
  /** Takes one place of the minute; the handle identifies this call when it settles. False when none may be taken. */
  take: (kind: TradingCallKind) => TradingPlace | null;
  /** The call ended: only one that never reached CoinGecko gives its place back; a 429 or a 5xx keeps it. */
  release: (place: TradingPlace, outcome: { sent: boolean }) => void;
  /** CoinGecko answered 429: nothing optional is sent for `retryAfterMs`. */
  limited: (retryAfterMs: number) => void;
  /** CoinGecko answered 5xx: nothing optional is sent for `backoffMs`. */
  failing: (backoffMs: number) => void;
  /** Calls sent in the last minute, refused ones excluded. */
  sent: () => number;
  /** Places the required work may still take right now (before a wait closes the minute). */
  free: () => number;
};

export type TradingPlace = { at: number; kind: TradingCallKind };

const MINUTE_MS = 60_000;

export function tradingBudget(options: { rpm: number; now?: () => number } = { rpm: 30 }): TradingBudget {
  const now = options.now ?? Date.now;
  const rpm = Math.max(1, Math.floor(options.rpm));
  const sent: TradingPlace[] = [];
  let limitedUntil = 0;
  let failingUntil = 0;
  const trim = (at: number) => {
    while (sent.length && sent[0].at <= at - MINUTE_MS) sent.shift();
  };
  const waiting = (at: number) => at < limitedUntil || at < failingUntil;
  return {
    take(kind) {
      const at = now();
      trim(at);
      // Required work keeps sending through a wait; its own client holds it back, and the minute is what counts.
      if (kind === 'optional' && waiting(at)) return null;
      if (sent.length >= rpm) return null;
      // One place of every minute is the required work's: the optional tier never takes the last one.
      if (kind === 'optional' && sent.length >= rpm - 1) return null;
      const place = { at, kind };
      sent.push(place);
      return place;
    },
    release(place, outcome) {
      if (outcome.sent) return;
      const index = sent.indexOf(place);
      if (index >= 0) sent.splice(index, 1);
    },
    limited(retryAfterMs) {
      limitedUntil = Math.max(limitedUntil, now() + Math.max(0, retryAfterMs));
    },
    failing(backoffMs) {
      failingUntil = Math.max(failingUntil, now() + Math.max(0, backoffMs));
    },
    sent() {
      trim(now());
      return sent.length;
    },
    free() {
      const at = now();
      trim(at);
      if (waiting(at)) return 0;
      return rpm - sent.length;
    },
  };
}
