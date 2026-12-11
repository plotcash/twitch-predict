/**
 * The trading worker's calls to CoinGecko share one quota per process: creation, context and resolution all
 * count against the same sliding minute, and a fixed share of it is reserved for resolving. Nothing optional
 * (the reference price of #202) is read while the minute is full, recovering from a rate limit or backing off,
 * or without a free place beyond that reservation.
 *
 * Only the worker uses this. The web app has its own client and its own quota, and no budget is shared between
 * processes: that would need CoinGecko to provide one, and it does not.
 */
export type TradingBudget = {
  /** One place of the minute is taken (a call is about to go out); false when none may be. */
  take: (kind: 'main' | 'optional') => boolean;
  /** The source answered (or refused) the call that took a place: only what it accepted counts against the minute. */
  settled: (answer: { ok: boolean; reason?: string; local?: true; retryAfterMs?: number; status?: number }) => void;
  /** CoinGecko answered 429: nothing is sent for `retryAfterMs`. */
  blocked: (retryAfterMs: number) => void;
  /** A server error: nothing is sent for `backoffMs`. */
  backoff: (backoffMs: number) => void;
  /** The calls sent in the last minute. */
  sent: () => number;
};

const MINUTE_MS = 60_000;
/** Announced by the resolution when the window ends, so the optional work knows how much it still needs. */
export type PendingResolution = () => number;

/**
 * `rpm` places per rolling minute (the client's own limit). The resolution may use all of it; everything else
 * may use the places above a reserve of one, so a due market always has a place even after a busy minute.
 */
export function tradingBudget(options: { rpm: number; now?: () => number } = { rpm: 30 }): TradingBudget {
  const now = options.now ?? Date.now;
  const rpm = Math.max(1, Math.floor(options.rpm));
  // One entry per call that took a place, removed again when the source refused it: the minute counts what it served.
  const sent: { at: number; kind: 'main' | 'optional' }[] = [];
  let inFlight: { at: number; kind: 'main' | 'optional' } | null = null;
  let blockedUntil = 0;
  let backoffUntil = 0;
  const trim = (at: number) => {
    while (sent.length && sent[0].at <= at - MINUTE_MS) sent.shift();
  };
  return {
    take(kind) {
      const at = now();
      trim(at);
      if (kind === 'optional' && (at < blockedUntil || at < backoffUntil)) return false;
      if (sent.length >= rpm) return false;
      // One place of every minute is the resolution's whatever else is queued: the optional read never takes it.
      if (kind === 'optional' && sent.length >= rpm - 1) return false;
      const place = { at, kind };
      sent.push(place);
      inFlight = place;
      return true;
    },
    settled(answer) {
      const refused = !answer.ok && (answer.local || answer.reason === 'rate_limited' || (answer.status ?? 0) >= 500);
      if (refused && inFlight) {
        const index = sent.indexOf(inFlight);
        if (index >= 0) sent.splice(index, 1);
      }
      inFlight = null;
    },
    blocked(retryAfterMs) {
      blockedUntil = Math.max(blockedUntil, now() + Math.max(0, retryAfterMs));
    },
    backoff(backoffMs) {
      backoffUntil = Math.max(backoffUntil, now() + Math.max(0, backoffMs));
    },
    sent() {
      trim(now());
      return sent.length;
    },
  };
}
