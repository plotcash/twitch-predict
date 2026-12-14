import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { CoinGeckoClient } from '../coingecko/client.js';
import { SessionError } from '../identity.js';
import type { Accounts } from './accounts.js';
import type { Database } from './database.js';
import { describeError } from './lol-creation.js';
import {
  TradingChannels, TradingConflict, TradingDataUnavailable, TradingInputError, tradingQuerySchema,
  type TradingChannelIdentity, type TradingSources,
} from './trading-channels.js';
import { TradingContextService } from './trading-context.js';

const COOKIE = 'plot_trading_operator';
const SESSION_MS = 8 * 60 * 60_000;
/** Per actor (one streamer, or the operator) and for the whole namespace, per minute. Each search costs up to 7 CoinGecko calls, each pick 1 or 2. */
const LIMITS = { search: { actor: 20, total: 60 }, asset: { actor: 10, total: 30 } } as const;
/** The same counter as the LoL operator: one password, one budget of attempts. */
/** How long a client is told to wait when CoinGecko failed without saying how long. */
const DEFAULT_RETRY_MS = 30_000;
const PASSWORD_LIMIT = { name: 'lol-operator-password', perMinute: 10 } as const;
const passwordInput = z.object({ password: z.string().min(1).max(1024) }).strict();
const loginInput = z.string().trim().toLowerCase().regex(/^[a-z0-9_]{1,40}$/);
const assetInput = z.object({ ref: z.unknown() }).strict();
const digest = (value: string) => createHash('sha256').update(value).digest();

class Forbidden extends Error {}

export type TradingRouterOptions = {
  /** The LoL operator password: one operator account for every operator panel. Without it the operator routes stay closed. */
  operatorPassword?: string;
  secure: boolean;
  sources?: Partial<TradingSources>;
};

/**
 * Trading channels over HTTP. Mounted at /api/trading only while PLOT_TRADING_ENABLED is on.
 * - /operator/*: the operator, with its own session cookie signed with the operator password.
 * - /streamer/*: a registered streamer, for their own channel, with the app session.
 * - GET /:login: anyone, the asset a channel is watching or 404. Registered first, so it wins for any one-segment path.
 */
export function tradingRouter(database: Database, accounts: Accounts, options: TradingRouterOptions) {
  const coingecko = options.sources?.coingecko ?? new CoinGeckoClient();
  const router = Router(), channels = new TradingChannels(database, { ...options.sources, coingecko }), context = new TradingContextService(coingecko);
  const json = (handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { await handler(req, res); } catch (error) {
      if (error instanceof TradingDataUnavailable) {
        res.set('Retry-After', String(Math.ceil((error.retryAfterMs ?? DEFAULT_RETRY_MS) / 1000)));
        res.status(503).json({ error: error.message, reason: error.reason }); return;
      }
      const known = error instanceof z.ZodError || error instanceof TradingInputError ? 400 : error instanceof SessionError ? 401
        : error instanceof Forbidden ? 403 : error instanceof TradingConflict ? 409 : undefined;
      if (known) { res.status(known).json({ error: error instanceof z.ZodError ? 'Check the data you entered.' : (error as Error).message }); return; }
      // A database error (it has a code) or a bug: never echo its message.
      if (!('code' in Object(error))) console.error('trading route failed', describeError(error));
      res.status('code' in Object(error) ? 503 : 500).json({ error: 'Trading is not available right now.' });
    }
  };
  /** True (and a 429 sent) when the actor or the namespace used up its budget. The actor is checked first, so a throttled actor does not spend the shared one. */
  const throttled = async (res: Response, kind: keyof typeof LIMITS, actor: string) => {
    const limit = LIMITS[kind];
    if (await database.allowRequest(`trading-${kind}:${actor}`, limit.actor) && await database.allowRequest(`trading-${kind}`, limit.total)) return false;
    res.set('Retry-After', '60').status(429).json({ error: kind === 'search' ? 'Too many searches. Try again in a minute.' : 'Too many changes. Try again in a minute.' });
    return true;
  };
  const search = async (req: Request, res: Response, actor: string) => {
    const query = tradingQuerySchema.parse(typeof req.query.q === 'string' ? req.query.q : '');
    if (await throttled(res, 'search', actor)) return;
    res.json(await channels.search(query));
  };
  const setAsset = async (res: Response, identity: TradingChannelIdentity, body: unknown, source: 'operator' | 'streamer', actor: string) => {
    const { ref } = assetInput.parse(body);
    if (await throttled(res, 'asset', actor)) return;
    const candidate = await channels.resolve(ref);
    if (!candidate) throw new TradingInputError('That asset no longer exists.');
    res.json({ channel: await channels.setTradingAsset(identity, candidate, source), candidate });
  };

  // First, so a channel called "streamer" or "operator" still reads publicly: the other routes all have two segments or more.
  router.get('/:login', json(async (req, res) => {
    const login = loginInput.safeParse(req.params.login);
    const channel = login.success ? await channels.getTradingChannel(login.data) : null;
    if (!channel?.asset) { res.status(404).json({ error: 'This channel is not watching an asset.' }); return; }
    res.json({ login: channel.login, displayName: channel.displayName, asset: channel.asset, assetSource: channel.assetSource, assetUpdatedAt: channel.assetUpdatedAt });
  }));

  // Registered before the streamer and operator routers, so a channel called "streamer" or "operator" still has its context.
  router.get('/:login/context', json(async (req, res) => {
    const login = loginInput.safeParse(req.params.login);
    const channel = login.success ? await channels.getTradingChannel(login.data) : null;
    if (!channel?.asset) { res.status(404).json({ error: 'This channel is not watching an asset.' }); return; }
    res.set('Cache-Control', 'no-store').json({ login: channel.login, displayName: channel.displayName, assetUpdatedAt: channel.assetUpdatedAt, context: await context.get(channel.asset) });
  }));

  const streamerIdentity = async (req: Request): Promise<TradingChannelIdentity> => {
    const me = await accounts.me(req.get('authorization')?.replace(/^Bearer /, '') ?? '');
    if (!me.twitch || !me.isStreamer || (await accounts.streamerChannel(me.twitch.id))?.id !== me.twitch.id) throw new Forbidden('Only a registered streamer can set up trading.');
    return { login: me.twitch.login, twitchId: me.twitch.id, displayName: me.twitch.displayName?.trim().slice(0, 80) || me.twitch.login };
  };
  const streamer = Router();
  streamer.get('/channel', json(async (req, res) => res.json({ channel: await channels.channelOrDefaults(await streamerIdentity(req)) })));
  streamer.get('/search', json(async (req, res) => { const me = await streamerIdentity(req); await search(req, res, `streamer:${me.twitchId}`); }));
  streamer.post('/settings', json(async (req, res) => res.json({ channel: await channels.configure(await streamerIdentity(req), req.body) })));
  streamer.post('/asset', json(async (req, res) => { const me = await streamerIdentity(req); await setAsset(res, me, req.body, 'streamer', `streamer:${me.twitchId}`); }));
  router.use('/streamer', streamer);

  const operator = Router(), password = options.operatorPassword;
  const cookie = { httpOnly: true, secure: options.secure, sameSite: 'strict' as const, path: '/api/trading/operator' };
  const sign = (expires: string) => createHmac('sha256', password!).update(JSON.stringify(['plot-trading-operator', database.namespace, expires])).digest('base64url');
  operator.use((_req, res, next) => { if (!password) { res.status(404).json({ error: 'Route not available' }); return; } next(); });
  operator.post('/session', json(async (req, res) => {
    const body = passwordInput.safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'Enter the password.' }); return; }
    if (!await database.allowRequest(PASSWORD_LIMIT.name, PASSWORD_LIMIT.perMinute)) { res.set('Retry-After', '60').status(429).json({ error: 'Too many attempts. Try again in a minute.' }); return; }
    if (!timingSafeEqual(digest(body.data.password), digest(password!))) { res.status(401).json({ error: 'Wrong password.' }); return; }
    const expires = String(Date.now() + SESSION_MS);
    res.cookie(COOKIE, `${expires}.${sign(expires)}`, { ...cookie, maxAge: SESSION_MS }).sendStatus(204);
  }));
  operator.use((req, res, next) => {
    const value = req.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) ?? '';
    const [expires, signature, extra] = value.split('.');
    const now = Date.now();
    if (extra !== undefined || !/^\d{13}$/.test(expires) || Number(expires) <= now || Number(expires) > now + SESSION_MS || !signature || !timingSafeEqual(digest(signature), digest(sign(expires)))) {
      res.status(401).json({ error: 'Enter the operator password.' }); return;
    }
    next();
  });
  operator.delete('/session', (_req, res) => { res.clearCookie(COOKIE, cookie).sendStatus(204); });
  operator.get('/channels', json(async (_req, res) => res.json({ channels: await channels.channels() })));
  operator.get('/search', json((req, res) => search(req, res, 'operator')));
  operator.get('/channels/:login', json(async (req, res) => {
    const login = loginInput.parse(req.params.login);
    const saved = await channels.getTradingChannel(login);
    res.json({ channel: saved ?? await channels.channelOrDefaults(await channels.operatorIdentity(login)) });
  }));
  operator.post('/channels/:login/settings', json(async (req, res) =>
    res.json({ channel: await channels.configure(await channels.operatorIdentity(loginInput.parse(req.params.login)), req.body) })));
  operator.post('/channels/:login/asset', json(async (req, res) =>
    setAsset(res, await channels.operatorIdentity(loginInput.parse(req.params.login)), req.body, 'operator', 'operator')));
  router.use('/operator', operator);

  return router;
}
