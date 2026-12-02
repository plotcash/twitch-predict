/**
 * Operator page for the LoL POC (/operador/lol): link Twitch channels to Riot accounts
 * and open, close or cancel their "next ranked game" point markets.
 * Uses the local bridge token from /api/pair, so it only works from the operator's server.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, Check, CircleDot, Clock, Gamepad2, Lock, Pencil, Plus, RefreshCw, Trash2, Trophy, Undo2, X } from 'lucide-react';
import { Button } from './components/button.js';
import { Input } from './components/input.js';
import { searchTwitch } from './twitch-search.js';
import type { TwitchChannelResult } from '../twitch-search.js';
import type { LolAccountLive, LolLink, LolRound } from '../lol/lol-markets.js';
import type { LolProfile } from '../lol/opgg-mcp.js';

const REGIONS = ['LAS', 'LAN', 'BR', 'NA', 'EUW', 'EUNE', 'KR', 'JP', 'OCE', 'TR', 'RU', 'ME', 'PH', 'SG', 'TH', 'TW', 'VN'] as const;
type MarketView = { key: string; prediction: { id: string }; totalPoints: number; totalBets: number };

let bridgeToken = '';
async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (!bridgeToken) {
    const pair = await fetch('/api/pair');
    if (!pair.ok) throw new Error('Abrí esta página desde el servidor local del operador.');
    bridgeToken = (await pair.json() as { token: string }).token;
  }
  const response = await fetch(path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { authorization: `Bearer ${bridgeToken}`, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Error ${response.status}`);
  return data;
}

const time = (value?: string) => value ? new Date(value).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const minutesSince = (value?: string) => value ? Math.max(0, Math.round((Date.now() - Date.parse(value)) / 60_000)) : 0;
const QUEUE_LABEL: Record<string, string> = { SOLORANKED: 'Ranked solo/dúo', FLEXRANKED: 'Ranked flex' };
const queueLabel = (queue?: string) => queue ? QUEUE_LABEL[queue] ?? queue.replaceAll('_', ' ').toLowerCase() : '';

/** One state label per round, always text plus icon (never color alone). */
function roundState(link: LolLink): { label: string; tone: 'open' | 'closed' | 'playing' | 'idle'; detail: string } {
  const round = link.round;
  if (!round || round.status === 'RESOLVED' || round.status === 'CANCELED')
    return { label: 'Sin mercado', tone: 'idle', detail: link.autoOpen ? 'Se abre solo cuando todas las cuentas estén fuera de partida.' : 'Apertura manual: abrilo cuando quieras.' };
  if (round.status === 'ACTIVE') {
    const closes = new Date(Date.parse(round.createdAt) + round.windowSeconds * 1000).toISOString();
    return { label: 'Apuestas abiertas', tone: 'open', detail: `Cierra a las ${time(closes)} o cuando empiece una ranked.` };
  }
  if (round.gameId) return { label: 'En partida', tone: 'playing', detail: `${round.riotId} · empezó hace ${minutesSince(round.gameStartedAt)} min. Se resuelve cuando OP.GG publique el resultado.` };
  return { label: 'Apuestas cerradas', tone: 'closed', detail: 'Esperando que empiece una ranked; si no empieza a tiempo, se devuelven las apuestas.' };
}

function lastResult(round?: LolRound) {
  if (!round) return null;
  if (round.status === 'RESOLVED') {
    const won = round.winningOutcomeId === 'win';
    const r = round.result;
    return { icon: <Trophy size={16} aria-hidden />, text: `Último: ${won ? 'ganó' : 'perdió'}${r ? ` · ${r.champion} ${r.kills}/${r.deaths}/${r.assists} · ${Math.round(r.lengthSeconds / 60)} min` : ''}` };
  }
  return { icon: <Undo2 size={16} aria-hidden />, text: `Último: reembolsado · ${round.reason ?? ''}` };
}

function LiveLine({ live }: { live?: LolAccountLive }) {
  if (!live) return <span className="lol-muted">Sin consultar todavía</span>;
  if (live.error) return <span className="lol-warning"><AlertTriangle size={14} aria-hidden /> Sin datos de OP.GG</span>;
  if (live.inGame) return <span className="lol-playing"><Gamepad2 size={14} aria-hidden /> En partida · {queueLabel(live.gameType)} · {minutesSince(live.startedAt)} min</span>;
  return <span className="lol-muted"><CircleDot size={14} aria-hidden /> Fuera de partida</span>;
}

function StreamerCard({ link, market, busy, onAction, onAuto, onEdit, onRemove }: {
  link: LolLink; market?: MarketView; busy: string;
  onAction: (action: 'open' | 'lock' | 'cancel') => void; onAuto: (value: boolean) => void; onEdit: () => void; onRemove: () => void;
}) {
  const state = roundState(link);
  const round = link.round && !['RESOLVED', 'CANCELED'].includes(link.round.status) ? link.round : undefined;
  const previous = lastResult(link.history[0] ?? (link.round && !round ? link.round : undefined));
  const StateIcon = state.tone === 'open' ? Clock : state.tone === 'playing' ? Gamepad2 : state.tone === 'closed' ? Lock : CircleDot;
  return <article className="lol-card" aria-label={`@${link.channel}`}>
    <header className="lol-card-head">
      <div>
        <h2>{link.displayName ?? link.channel}</h2>
        <a href={`https://www.twitch.tv/${link.channel}`} target="_blank" rel="noopener noreferrer">twitch.tv/{link.channel}</a>
      </div>
      <span className="lol-state" data-tone={state.tone}><StateIcon size={14} aria-hidden />{state.label}</span>
    </header>
    <p className="lol-detail">{state.detail}</p>
    {round && market && <p className="lol-pool"><strong>{market.totalPoints.toLocaleString('es-AR')} puntos</strong> en juego · {market.totalBets} {market.totalBets === 1 ? 'apuesta' : 'apuestas'} · <a href={`/app?market=${encodeURIComponent(market.key)}#markets`}>Ver en la app</a></p>}

    <ul className="lol-accounts">
      {link.accounts.map(account => {
        const live = link.live.find(l => l.riotId === account.riotId);
        const solo = account.profile?.ranks.SOLORANKED;
        return <li key={`${account.region}:${account.riotId}`}>
          <span className="lol-account-name">{account.riotId} <small>{account.region}{solo ? ` · ${solo}` : ''}</small></span>
          <LiveLine live={live} />
        </li>;
      })}
    </ul>
    {previous && <p className="lol-last">{previous.icon}{previous.text}</p>}
    {link.lastError && <p className="lol-error" role="status"><AlertTriangle size={14} aria-hidden /> {link.lastError}</p>}

    <div className="lol-actions">
      {!round && <Button variant="secondary" onClick={() => onAction('open')} loading={busy === 'open'} disabled={!!busy}><Plus size={16} aria-hidden />Abrir mercado</Button>}
      {round?.status === 'ACTIVE' && <Button variant="secondary" onClick={() => onAction('lock')} loading={busy === 'lock'} disabled={!!busy}><Lock size={16} aria-hidden />Cerrar apuestas</Button>}
      {round && <Button variant="outline" onClick={() => { if (confirm(`¿Cancelar el mercado de @${link.channel}? Se devuelven todas las apuestas.`)) onAction('cancel'); }} loading={busy === 'cancel'} disabled={!!busy}><Undo2 size={16} aria-hidden />Cancelar y reembolsar</Button>}
    </div>
    <footer className="lol-card-foot">
      <label className="lol-switch">
        <input type="checkbox" checked={link.autoOpen} disabled={!!busy && busy !== 'auto'} onChange={e => onAuto(e.currentTarget.checked)} />
        <span>Apertura automática</span>
      </label>
      <div className="lol-foot-buttons">
        <button type="button" className="lol-icon-button" onClick={onEdit} aria-label={`Editar @${link.channel}`}><Pencil size={18} aria-hidden /></button>
        <button type="button" className="lol-icon-button" onClick={onRemove} aria-label={`Quitar @${link.channel}`}><Trash2 size={18} aria-hidden /></button>
      </div>
    </footer>
  </article>;
}

type DraftAccount = { riotId: string; region: string; profile?: LolProfile; error?: string; checking?: boolean };

function StreamerForm({ initial, onCancel, onSaved }: { initial?: LolLink; onCancel: () => void; onSaved: () => void }) {
  const [channel, setChannel] = useState(initial?.channel ?? '');
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '');
  const [suggestions, setSuggestions] = useState<TwitchChannelResult[]>([]);
  const [accounts, setAccounts] = useState<DraftAccount[]>(initial?.accounts.map(a => ({ riotId: a.riotId, region: a.region })) ?? [{ riotId: '', region: 'LAS' }]);
  const [autoOpen, setAutoOpen] = useState(initial?.autoOpen ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const editing = !!initial;

  useEffect(() => {
    const query = channel.trim().replace(/^@/, '');
    if (editing || query.length < 2 || suggestions.some(s => s.login === query.toLowerCase())) { setSuggestions(s => query.length < 2 ? [] : s); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => { searchTwitch(query, controller.signal).then(setSuggestions).catch(() => {}); }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [channel, editing, suggestions]);

  const update = (index: number, patch: Partial<DraftAccount>) => setAccounts(list => list.map((a, i) => i === index ? { ...a, ...patch } : a));
  const verify = async (index: number) => {
    const account = accounts[index];
    update(index, { checking: true, error: undefined, profile: undefined });
    try { update(index, { checking: false, profile: await api<LolProfile>('/api/lol/lookup', { body: { riotId: account.riotId, region: account.region } }) }); }
    catch (e) { update(index, { checking: false, error: (e as Error).message }); }
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true); setError('');
    try {
      await api('/api/lol/links', { body: { channel, ...(displayName.trim() ? { displayName: displayName.trim() } : {}), autoOpen, accounts: accounts.filter(a => a.riotId.trim()).map(a => ({ riotId: a.riotId.trim(), region: a.region })) } });
      onSaved();
    } catch (e) { setError((e as Error).message); setSaving(false); }
  };

  return <form className="lol-form" onSubmit={save}>
    <header className="lol-form-head">
      <h2>{editing ? `Editar @${initial.channel}` : 'Agregar streamer'}</h2>
      <button type="button" className="lol-icon-button" onClick={onCancel} aria-label="Cerrar"><X size={20} aria-hidden /></button>
    </header>

    <label className="lol-field">
      <span>Usuario de Twitch</span>
      <Input value={channel} onChange={e => setChannel(e.currentTarget.value)} placeholder="ej. elstreamer" autoCapitalize="none" autoCorrect="off" spellCheck={false} required disabled={editing} />
    </label>
    {!editing && suggestions.length > 0 && <ul className="lol-suggestions" aria-label="Canales de Twitch">
      {suggestions.slice(0, 5).map(s => <li key={s.login}><button type="button" onClick={() => { setChannel(s.login); setDisplayName(s.displayName); setSuggestions([s]); }}>
        <span>{s.displayName}</span><small>@{s.login}{s.live ? ' · en vivo' : ''}</small>{s.login === channel.toLowerCase() && <Check size={16} aria-label="Elegido" />}
      </button></li>)}
    </ul>}
    <label className="lol-field">
      <span>Nombre para mostrar <small>(opcional)</small></span>
      <Input value={displayName} onChange={e => setDisplayName(e.currentTarget.value)} placeholder="Como aparece en el mercado" maxLength={60} />
    </label>

    <fieldset className="lol-field">
      <legend>Cuentas de LoL</legend>
      <p className="lol-hint">Cualquiera de estas cuentas puede decidir el mercado: cuenta la primera ranked que empiece.</p>
      {accounts.map((account, index) => <div className="lol-account-row" key={index}>
        <div className="lol-account-inputs">
          <Input value={account.riotId} onChange={e => update(index, { riotId: e.currentTarget.value, profile: undefined, error: undefined })} placeholder="Nombre#TAG" aria-label={`Riot ID ${index + 1}`} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          <select value={account.region} onChange={e => update(index, { region: e.currentTarget.value, profile: undefined, error: undefined })} aria-label={`Región ${index + 1}`}>
            {REGIONS.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          {accounts.length > 1 && <button type="button" className="lol-icon-button" onClick={() => setAccounts(list => list.filter((_, i) => i !== index))} aria-label={`Quitar cuenta ${index + 1}`}><Trash2 size={18} aria-hidden /></button>}
        </div>
        <div className="lol-account-check">
          <Button type="button" variant="secondary" size="sm" onClick={() => verify(index)} loading={account.checking} disabled={!/.#./.test(account.riotId)}>Verificar en OP.GG</Button>
          {account.profile && <span className="lol-ok"><Check size={14} aria-hidden /> {account.profile.riotId} · nivel {account.profile.level ?? '?'}{account.profile.ranks.SOLORANKED ? ` · ${account.profile.ranks.SOLORANKED}` : ''}</span>}
          {account.error && <span className="lol-warning"><AlertTriangle size={14} aria-hidden /> {account.error}</span>}
        </div>
      </div>)}
      {accounts.length < 5 && <Button type="button" variant="ghost" size="sm" onClick={() => setAccounts(list => [...list, { riotId: '', region: list.at(-1)?.region ?? 'LAS' }])}><Plus size={16} aria-hidden />Agregar otra cuenta</Button>}
    </fieldset>

    <label className="lol-switch">
      <input type="checkbox" checked={autoOpen} onChange={e => setAutoOpen(e.currentTarget.checked)} />
      <span>Apertura automática <small>Abre un mercado cada vez que el streamer queda fuera de partida.</small></span>
    </label>
    {error && <p className="lol-error" role="alert"><AlertTriangle size={14} aria-hidden /> {error}</p>}
    <div className="lol-bottom-bar">
      <Button type="submit" size="lg" loading={saving}>{editing ? 'Guardar cambios' : 'Agregar streamer'}</Button>
    </div>
  </form>;
}

function OperatorPage() {
  const [links, setLinks] = useState<LolLink[] | null>(null);
  const [markets, setMarkets] = useState<MarketView[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<{ channel: string; action: string } | null>(null);
  const [form, setForm] = useState<{ initial?: LolLink } | null>(null);
  const loading = useRef(false), again = useRef(false);

  // A refresh requested while one is running runs right after it, so actions never show stale state.
  const refresh = useCallback(async () => {
    if (loading.current) { again.current = true; return; }
    loading.current = true;
    try {
      do {
        again.current = false;
        const [data, marketList] = await Promise.all([api<{ links: LolLink[] }>('/api/lol/links'), fetch('/api/markets').then(r => r.ok ? r.json() as Promise<MarketView[]> : [])]);
        setLinks(data.links); setMarkets(marketList); setError('');
      } while (again.current);
    } catch (e) { setError((e as Error).message); }
    finally { loading.current = false; }
  }, []);
  const replace = (link: LolLink) => setLinks(list => list?.map(l => l.channel === link.channel ? link : l) ?? list);
  useEffect(() => { void refresh(); const timer = setInterval(() => void refresh(), 10_000); return () => clearInterval(timer); }, [refresh]);

  const byPrediction = useMemo(() => new Map(markets.map(m => [m.prediction.id, m])), [markets]);
  const run = async (channel: string, action: string, task: () => Promise<unknown>) => {
    setBusy({ channel, action }); setError('');
    try {
      const result = await task();
      if (result && typeof result === 'object' && 'channel' in result) replace(result as LolLink);
      void refresh();
    } catch (e) { setError((e as Error).message); void refresh(); } finally { setBusy(null); }
  };

  if (form) return <main className="lol-page"><StreamerForm initial={form.initial} onCancel={() => setForm(null)} onSaved={() => { setForm(null); void refresh(); }} /></main>;
  return <main className="lol-page">
    <header className="lol-page-head">
      <div><h1>Streamers de LoL</h1><p>Mercados en puntos: “¿gana su próxima ranked?”. Se resuelven con OP.GG.</p></div>
      <button type="button" className="lol-icon-button" onClick={() => void refresh()} aria-label="Actualizar"><RefreshCw size={18} aria-hidden /></button>
    </header>
    {error && <p className="lol-error" role="alert"><AlertTriangle size={14} aria-hidden /> {error}</p>}
    {links === null && !error && <p className="lol-muted" role="status">Cargando…</p>}
    {links?.length === 0 && <p className="lol-empty">Todavía no hay streamers. Agregá uno con su usuario de Twitch y sus cuentas de LoL.</p>}
    <div className="lol-list">
      {links?.map(link => <StreamerCard key={link.channel} link={link} market={link.round ? byPrediction.get(link.round.predictionId) : undefined}
        busy={busy?.channel === link.channel ? busy.action : ''}
        onAction={action => run(link.channel, action, () => api(`/api/lol/links/${link.channel}/${action}`, { body: {} }))}
        onAuto={value => { replace({ ...link, autoOpen: value }); void run(link.channel, 'auto', () => api(`/api/lol/links/${link.channel}/auto-open`, { body: { autoOpen: value } })); }}
        onEdit={() => setForm({ initial: link })}
        onRemove={() => { if (confirm(`¿Quitar @${link.channel}? Si hay un mercado en curso, se devuelven las apuestas.`)) void run(link.channel, 'remove', () => api(`/api/lol/links/${link.channel}`, { method: 'DELETE' })); }} />)}
    </div>
    <div className="lol-bottom-bar">
      <Button size="lg" onClick={() => setForm({})}><Plus size={18} aria-hidden />Agregar streamer</Button>
    </div>
  </main>;
}

const root = document.getElementById('lol-root');
if (root) createRoot(root).render(<OperatorPage />);
