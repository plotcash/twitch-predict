import { reportUnauthorized } from './unauthorized.js';
export type PlotAccount = { wallet: string; balance: string | null; readStatus: 'finalized' | 'confirming'; positions: { marketId: string; optionId: string; optionIndex: number; sequence: string; stake: string; payout: string | null; claimed: boolean; chainStatus: 'open' | 'locked' | 'resolved' | 'canceled' }[] };
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const integer = (x: unknown) => typeof x === 'string' && /^(0|[1-9]\d*)$/.test(x) && BigInt(x) <= 18446744073709551615n;
export function parsePlotAccount(input: unknown, wallet: string): PlotAccount {
  if (!object(input) || input.wallet !== wallet || !(input.balance === null || integer(input.balance)) || !['finalized', 'confirming'].includes(String(input.readStatus)) || !Array.isArray(input.positions) || !input.positions.every((p: unknown) => object(p) && typeof p.marketId === 'string' && typeof p.optionId === 'string' && Number.isInteger(p.optionIndex) && Number(p.optionIndex) >= 0 && Number(p.optionIndex) <= 5 && integer(p.sequence) && integer(p.stake) && (p.payout === null || integer(p.payout)) && typeof p.claimed === 'boolean' && ['open','locked','resolved','canceled'].includes(String(p.chainStatus)))) throw new Error('Invalid PLOT account or a different wallet.');
  return input as PlotAccount;
}
export interface PlotAuthenticatedTransport { request(path: string, init: RequestInit): Promise<unknown> }
/** Token is held only by the injected session; never persisted with account data. */
export class PlotAccountClient {
  constructor(private readonly transport: PlotAuthenticatedTransport, private readonly wallet: string, private readonly providerId?: string) {}
  async read() { return parsePlotAccount(await this.transport.request(this.providerId ? `/api/plot/v1/account?providerId=${encodeURIComponent(this.providerId)}` : '/api/plot/v1/account', { method: 'GET', signal: AbortSignal.timeout(20_000) }), this.wallet); }
}
export function plotTransport(base: string, token: () => Promise<string>, request: typeof fetch = fetch): PlotAuthenticatedTransport {
  return { async request(path, init) {
    const session = await token(); if (!session) throw new Error('Sign in to Plot.');
    const response = await request(`${base}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${session}`, accept: 'application/json', 'content-type': 'application/json' } });
    // The server's own `code` travels with the error so callers can tell apart answers that share a status.
    // A 401 means this session may have ended: the app re-reads it instead of waiting for its next poll.
    if (response.status === 401) reportUnauthorized();
    if (!response.ok) { const body = await Promise.resolve().then(() => response.json()).catch(() => null) as { code?: unknown } | null; throw Object.assign(new Error(`PLOT request pending or rejected (${response.status}).`), { code: typeof body?.code === 'string' ? body.code : undefined }); }
    return response.json();
  } };
}
