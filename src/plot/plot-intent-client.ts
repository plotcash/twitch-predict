import type { PlotAuthenticatedTransport } from './plot-account-client.js';
import type { PlotStorage } from './storage.js';
export type PlotOperation = 'place_prediction' | 'claim' | 'add_incentive';
export type PlotRequest = { wallet: string; operation: PlotOperation; parameters: { marketIdentity: string; option?: number; amount?: string; sequence?: string } };
export type IntentStatus = 'prepared' | 'submitted' | 'confirmed' | 'failed' | 'expired_absent';
export type Prepared = { id: string; transaction: string; lastValidBlockHeight: number; status: IntentStatus };
/** What the card showed when the bet was prepared, so a verified bet can show before it finalizes. Only the managed client keeps it. */
export type ShownBet = { marketId: string; optionId: string; stakeBefore: string; poolBefore: string };
export type IntentState = { key: string; request: PlotRequest; id?: string; signature?: string; /** Wallet provider's transaction id (managed wallets). */ providerRef?: string; stage: 'preparing' | 'prepared' | 'submitting' | 'submitted' | 'confirmed' | 'failed' | 'expired_absent'; /** Absent in operations saved by earlier versions. */ shown?: ShownBet };
export interface PlotIntentApi { prepare(key: string, request: PlotRequest): Promise<Prepared>; /** Resolves with the server's status when it reports one. */ submit(id: string, transaction: string): Promise<IntentStatus | void>; reconcile(id: string): Promise<IntentStatus> }
export interface PlotTransactionSigner { sign(transaction: string, expectedWallet: string, request: PlotRequest): Promise<string> }
/** An operation signed right after it was prepared does not need to be prepared again. */
export const isJustPrepared = (preparedAt: number) => { const age = Date.now() - preparedAt; return age >= 0 && age < 20_000; };
const statuses: IntentStatus[] = ['prepared','submitted','confirmed','failed','expired_absent'];
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const u64 = (x: unknown) => typeof x === 'string' && /^(0|[1-9]\d*)$/.test(x) && BigInt(x) <= 18446744073709551615n;
function validateRequest(r: PlotRequest) {
  if (!r.wallet || !/^[0-9a-f]{64}$/.test(r.parameters.marketIdentity) || !['place_prediction','claim'].includes(r.operation)) throw new Error('Invalid PLOT intent.');
  if (r.operation === 'place_prediction' && (!Number.isInteger(r.parameters.option) || r.parameters.option! < 0 || r.parameters.option! > 5 || !u64(r.parameters.amount) || r.parameters.amount === '0' || !u64(r.parameters.sequence))) throw new Error('Invalid PLOT prediction.');
  if (r.operation === 'claim' && (r.parameters.option !== undefined || r.parameters.amount !== undefined || r.parameters.sequence !== undefined)) throw new Error('Invalid PLOT claim.');
}
const path = '/api/plot/v1/intents';
export class PlotHttpIntentApi implements PlotIntentApi {
  constructor(private readonly transport: PlotAuthenticatedTransport) {}
  async prepare(key: string, request: PlotRequest): Promise<Prepared> {
    const x = await this.transport.request(path, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(request) });
    if (!record(x) || typeof x.id !== 'string' || !x.id || typeof x.transaction !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(x.transaction) || !Number.isSafeInteger(x.lastValidBlockHeight) || Number(x.lastValidBlockHeight) < 1 || !statuses.includes(x.status as IntentStatus)) throw new Error('Invalid intent response.');
    return x as Prepared;
  }
  async submit(id: string, transaction: string) {
    const x = await this.transport.request(`${path}/${encodeURIComponent(id)}/submit`, { method: 'POST', body: JSON.stringify({ transaction }) });
    if (record(x) && statuses.includes(x.status as IntentStatus)) return x.status as IntentStatus;
  }
  async get(id: string) {
    const x = await this.transport.request(`${path}/${encodeURIComponent(id)}`, { method: 'GET' });
    if (!record(x) || x.id !== id || !statuses.includes(x.status as IntentStatus)) throw new Error('Invalid intent state.');
    return x.status as IntentStatus;
  }
  async reconcile(id: string) {
    const x = await this.transport.request(`${path}/${encodeURIComponent(id)}/reconcile`, { method: 'POST' });
    if (!record(x) || !statuses.includes(x.status as IntentStatus)) throw new Error('Invalid intent state.');
    return x.status as IntentStatus;
  }
}
/** Persists the idempotency key before any network call; ambiguous submission is never replayed. */
export class PlotIntentController {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly storageKey: string;
  /** The last prepared transaction, usable once by the signature that follows it. Lost on reload. */
  private fresh: { prepared: Prepared; preparedAt: number } | null = null;
  constructor(private readonly store: PlotStorage, private readonly api: PlotIntentApi, private readonly signer: PlotTransactionSigner, scope: string) { this.storageKey = `plot.intent.v1.${scope}`; }
  private run<T>(fn: () => Promise<T>): Promise<T> { const work = this.queue.then(fn); this.queue = work.catch(() => {}); return work; }
  private async load(): Promise<IntentState | null> { const raw = await this.store.getItem(this.storageKey); return raw ? JSON.parse(raw) as IntentState : null; }
  private save(state: IntentState) { return this.store.setItem(this.storageKey, JSON.stringify(state)); }
  state() { return this.run(() => this.load()); }
  /** `shown` is ignored: a Phantom `submitted` is not verified by our server, so it shows nothing until it finalizes. */
  start(key: string, request: PlotRequest, _shown?: ShownBet) {
    const snapshot = JSON.parse(JSON.stringify(request)) as PlotRequest;
    return this.run(async () => {
    validateRequest(snapshot); if (!key || key.length > 128) throw new Error('Invalid intent key.');
    // An unsigned intent never left this device, so a new operation may replace it.
    const previous = await this.load(); if (previous && ['submitting','submitted'].includes(previous.stage)) throw new Error('An operation is still being reconciled.');
    const state: IntentState = { key, request: snapshot, stage: 'preparing' }; await this.save(state); return this.prepareSaved(state);
  }); }
  private async prepareSaved(state: IntentState) {
    this.fresh = null;
    const prepared = await this.api.prepare(state.key, state.request);
    if (state.id && state.id !== prepared.id) throw new Error('The intent identity changed.');
    state.id = prepared.id; state.stage = prepared.status; await this.save(state);
    this.fresh = { prepared, preparedAt: Date.now() }; return { state, prepared };
  }
  /** Retrying prepare uses the original key and request, including after a lost response. */
  resumePreparation() { return this.run(async () => { const state = await this.load(); if (!state || !['preparing','prepared'].includes(state.stage)) throw new Error('Nothing prepared to resume.'); return this.prepareSaved(state); }); }
  private takeFresh(id: string) { const fresh = this.fresh; this.fresh = null; return fresh && fresh.prepared.id === id && isJustPrepared(fresh.preparedAt) ? fresh.prepared : null; }
  /** `onSigned` runs once the signed operation is recorded, before the server has accepted it. */
  signAndSubmit(onSigned?: (state: IntentState) => void) { return this.run(async () => {
    const state = await this.load(); if (!state || state.stage !== 'prepared' || !state.id) throw new Error('Intent not prepared.');
    const reused = this.takeFresh(state.id), prepared = reused ?? (await this.prepareSaved(state)).prepared;
    this.fresh = null;
    if (prepared.status !== 'prepared') return state;
    const signed = await this.signer.sign(prepared.transaction, state.request.wallet, state.request);
    state.stage = 'submitting'; await this.save(state);
    onSigned?.({ ...state });
    const status = await this.api.submit(prepared.id, signed);
    state.stage = status === 'confirmed' ? 'confirmed' : 'submitted'; await this.save(state); return state;
  }); }
  reconcile() { return this.run(async () => {
    const state = await this.load(); if (!state?.id || !['submitting','submitted'].includes(state.stage)) throw new Error('Nothing sent to reconcile.');
    const status = await this.api.reconcile(state.id);
    // A submit may have reached the server even if it still reports prepared: do not re-sign.
    state.stage = status === 'prepared' ? 'submitting' : status; await this.save(state); return state;
  }); }
}
