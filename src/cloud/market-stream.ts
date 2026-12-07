/**
 * One open stream: the route writes each chunk to its response, and `end` finishes it on shutdown. `buffered` is what the
 * response still holds unsent, and `destroy` drops a client that stopped reading.
 */
export type MarketStreamClient = { write(chunk: string): void; end?(): void; buffered?(): number; destroy?(): void };
export type MarketStreamHub = {
  /** null if the global limit is reached; otherwise the function that closes the subscription (safe to call twice). */
  open(key: string, read: () => Promise<unknown[]>, client: MarketStreamClient): (() => void) | null;
  /** Open subscriptions across all keys. */
  size(): number;
  /** On shutdown: ends every stream and stops all timers, so `server.close()` does not wait for them. Later opens get null. */
  closeAll(): void;
};
/** Global, not per IP: with `trust proxy` off every request comes from the proxy's address. */
export const MAX_MARKET_STREAMS = 2000;
/** Unsent bytes past which a client that stopped reading is dropped instead of piling up memory. */
export const MAX_STREAM_BUFFERED = 1 << 20;

type Feed = { clients: Map<MarketStreamClient, () => void>; waiting: Set<MarketStreamClient>; last: string | null; reading: boolean; read: () => Promise<unknown[]>; timer: ReturnType<typeof setInterval> };
const event = (body: string) => `event: markets\ndata: ${body}\n\n`;
const unref = (timer: ReturnType<typeof setInterval>) => { (timer as { unref?: () => void }).unref?.(); return timer; };

/**
 * Pushes the market feed to open streams. Each query key is read once per tick, only while it has clients, and the body
 * (`{markets}`, as `GET /markets` sends it) goes out only when it changed. Nothing is written synchronously from `open`,
 * so the caller can send its headers first.
 */
export function marketStreamHub(o: { tickMs?: number; heartbeatMs?: number; max?: number; maxBuffered?: number } = {}): MarketStreamHub {
  const tickMs = o.tickMs ?? 1000, heartbeatMs = o.heartbeatMs ?? 25_000, max = o.max ?? MAX_MARKET_STREAMS, maxBuffered = o.maxBuffered ?? MAX_STREAM_BUFFERED;
  const feeds = new Map<string, Feed>();
  let count = 0, heartbeat: ReturnType<typeof setInterval> | null = null, shut = false;
  /** A write to a connection that is going away fails; its own close ends the subscription. One that stopped reading is dropped. */
  const send = (feed: Feed, client: MarketStreamClient, chunk: string) => {
    try { client.write(chunk); } catch { return; /* closed by its 'close' handler */ }
    if ((client.buffered?.() ?? 0) <= maxBuffered) return;
    feed.clients.get(client)?.();
    try { (client.destroy ?? client.end)?.call(client); } catch { /* already gone */ }
  };
  const refresh = async (key: string, feed: Feed) => {
    if (feed.reading) return;
    feed.reading = true;
    try {
      const body = JSON.stringify({ markets: await feed.read() });
      // The key may have closed meanwhile, or the feed not changed.
      if (feeds.get(key) !== feed || body === feed.last) return;
      feed.last = body; feed.waiting.clear();
      for (const client of [...feed.clients.keys()]) send(feed, client, event(body));
    } catch { /* keeps the last body; the next tick tries again */ }
    finally { feed.reading = false; }
  };
  return {
    size: () => count,
    closeAll() {
      shut = true;
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      const open = [...feeds.values()];
      feeds.clear(); count = 0;
      for (const feed of open) {
        clearInterval(feed.timer);
        const clients = [...feed.clients.keys()];
        feed.clients.clear(); feed.waiting.clear();
        // The browser reconnects to another instance, or falls back to polling.
        for (const client of clients) { try { client.end?.(); } catch { /* already gone */ } }
      }
    },
    open(key, read, client) {
      if (shut || count >= max) return null;
      let feed = feeds.get(key);
      if (!feed) {
        const created: Feed = { clients: new Map(), waiting: new Set(), last: null, reading: false, read, timer: unref(setInterval(() => void refresh(key, created), tickMs)) };
        feeds.set(key, feed = created);
      }
      const current = feed;
      const close = () => {
        // Once: a second call, or the response closing after closeAll or after being dropped, finds the client gone.
        if (!current.clients.delete(client)) return;
        count--; current.waiting.delete(client);
        if (!current.clients.size) { clearInterval(current.timer); if (feeds.get(key) === current) feeds.delete(key); }
        if (!count && heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      };
      current.clients.set(client, close); count++;
      // Proxies (Cloudflare closes after 100 s) and the browser must see traffic on a quiet feed.
      heartbeat ??= unref(setInterval(() => { for (const each of [...feeds.values()]) for (const open of [...each.clients.keys()]) send(each, open, ': ping\n\n'); }, heartbeatMs));
      if (current.last === null) void refresh(key, current);
      else {
        // The last body goes out right after the caller's headers, unless a newer one reached this client first.
        current.waiting.add(client);
        queueMicrotask(() => { if (current.waiting.delete(client) && current.clients.has(client) && current.last !== null) send(current, client, event(current.last)); });
      }
      return close;
    },
  };
}
