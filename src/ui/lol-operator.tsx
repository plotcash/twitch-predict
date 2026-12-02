/**
 * Operator page for the LoL POC (/operador/lol): link Twitch channels to Riot accounts
 * and open, close or cancel their "next ranked game" point markets (win, kills, deaths, assists).
 * Uses the local bridge token from /api/pair, so it only works from the operator's server.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, Check, CircleDot, Clock, Gamepad2, Lock, Pencil, Plus, RefreshCw, Search, Sparkles, Trash2, Trophy, Undo2, X } from 'lucide-react';
import { Button } from './components/button.js';
import { Input } from './components/input.js';
import { searchTwitch } from './twitch-search.js';
import type { TwitchChannelResult } from '../twitch-search.js';
import type { LolAccountLive, LolLink, LolRound, LolStat, LolVerification, LolVerifiedAccount } from '../lol/lol-markets.js';
import type { LolCandidate } from '../lol/opgg-search.js';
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
    const stats = statOutcomes(round);
    return { icon: <Trophy size={16} aria-hidden />, text: `Último: ${won ? 'ganó' : 'perdió'}${r ? ` · ${r.champion} ${r.kills}/${r.deaths}/${r.assists} · ${Math.round(r.lengthSeconds / 60)} min` : ''}${stats ? ` · ${stats}` : ''}` };
  }
  return { icon: <Undo2 size={16} aria-hidden />, text: `Último: reembolsado · ${round.reason ?? ''}` };
}

const STAT_LABEL: Record<LolStat, string> = { kills: 'Kills', deaths: 'Muertes', assists: 'Asistencias' };
const decimal = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });

/** The round's markets: who wins, then one over/under per stat line. */
function roundMarkets(round: LolRound, byPrediction: Map<string, MarketView>) {
  return [
    { id: round.predictionId, label: 'Gana o pierde', detail: '', market: byPrediction.get(round.predictionId) },
    ...(round.stats ?? []).map(s => ({
      id: `${round.predictionId}-${s.stat}`, label: `${STAT_LABEL[s.stat]}: más o menos de ${decimal(s.line)}`,
      detail: `promedio ${decimal(s.average)} en ${s.games} partidas`, market: byPrediction.get(`${round.predictionId}-${s.stat}`),
    })),
  ];
}

/** Over/under outcome per stat of a resolved round, in words. */
function statOutcomes(round: LolRound) {
  if (round.status !== 'RESOLVED' || !round.result || !round.stats?.length) return '';
  return round.stats.map(s => `${STAT_LABEL[s.stat].toLowerCase()} ${round.result![s.stat] > s.line ? 'más' : 'menos'} de ${decimal(s.line)}`).join(' · ');
}

function LiveLine({ live }: { live?: LolAccountLive }) {
  if (!live) return <span className="lol-muted">Sin consultar todavía</span>;
  if (live.error) return <span className="lol-warning"><AlertTriangle size={14} aria-hidden /> Sin datos de OP.GG</span>;
  if (live.inGame) return <span className="lol-playing"><Gamepad2 size={14} aria-hidden /> En partida · {queueLabel(live.gameType)} · {minutesSince(live.startedAt)} min</span>;
  return <span className="lol-muted"><CircleDot size={14} aria-hidden /> Fuera de partida</span>;
}

function StreamerCard({ link, byPrediction, busy, onAction, onAuto, onEdit, onRemove }: {
  link: LolLink; byPrediction: Map<string, MarketView>; busy: string;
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
    {round && <ul className="lol-markets" aria-label="Mercados de la ronda">
      {roundMarkets(round, byPrediction).map(({ id, label, detail, market }) => <li key={id}>
        <span className="lol-market-name">{label}{detail && <small>{detail}</small>}</span>
        {market
          ? <span className="lol-market-pool">{market.totalPoints.toLocaleString('es-AR')} pts · {market.totalBets} {market.totalBets === 1 ? 'apuesta' : 'apuestas'} · <a href={`/app?market=${encodeURIComponent(market.key)}#markets`} aria-label={`Ver ${label} en la app`}>Ver</a></span>
          : <span className="lol-muted">Publicando…</span>}
      </li>)}
    </ul>}

    <ul className="lol-accounts">
      {link.accounts.map(account => {
        const live = link.live.find(l => l.riotId === account.riotId);
        const solo = account.profile?.ranks.SOLORANKED;
        return <li key={`${account.region}:${account.riotId}`}>
          <span className="lol-account-name">{account.riotId} <small>{account.region}{solo ? ` · ${solo}` : ''}</small></span>
          <LiveLine live={live} />
          {account.verified
            ? <span className="lol-muted"><Check size={14} aria-hidden /> Verificada el {new Date(account.verified.at).toLocaleDateString('es-AR')} con {account.verified.champion || 'su campeón'}</span>
            : <span className="lol-muted">Sin verificar en vivo (vinculada antes)</span>}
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

/** An account in the form: kept from the saved link, or new with its live verification token. */
type DraftAccount = { riotId: string; region: string; kept?: boolean; verification?: string; champion?: string; championImageUrl?: string };
type SearchResult = { candidates: LolCandidate[]; page: number; lastPage: number; total: number; warning?: string };
const keyOf = (a: { riotId: string; region: string }) => `${a.region}:${a.riotId.normalize('NFC').toLowerCase()}`;
const daysSince = (value?: string) => value ? Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 86_400_000)) : undefined;
const activity = (value?: string) => { const d = daysSince(value); return d === undefined ? '' : d === 0 ? 'activa hoy' : d === 1 ? 'activa ayer' : `activa hace ${d} días`; };

function CandidateRow({ candidate, selected, disabled, onToggle }: { candidate: LolCandidate; selected: boolean; disabled: boolean; onToggle: () => void }) {
  const blocked = !!candidate.linkedTo;
  return <li className="lol-candidate" data-lookalike={candidate.lookalike ? '' : undefined}>
    <label>
      <input type="checkbox" checked={selected} disabled={blocked || (disabled && !selected)} onChange={onToggle} />
      <span className="lol-candidate-body">
        <span className="lol-account-name">{candidate.riotId} <small>{candidate.region}</small></span>
        <small className="lol-candidate-meta">{[candidate.rank ?? 'sin rango', candidate.level ? `nivel ${candidate.level}` : '', activity(candidate.updatedAt)].filter(Boolean).join(' · ')}</small>
        <span className="lol-chips">
          <span className="lol-chip">{candidate.source === 'lolpros' ? 'lolpros · cuenta del canal' : 'OP.GG'}</span>
          {candidate.proNickname && <span className="lol-chip">{candidate.proNickname}</span>}
        </span>
        {candidate.lookalike && <span className="lol-warning"><AlertTriangle size={14} aria-hidden /> Posible imitación: {candidate.lookalike}</span>}
        {blocked && <span className="lol-muted">Ya vinculada a @{candidate.linkedTo}</span>}
      </span>
    </label>
  </li>;
}

function VerifyCard({ result, draft, onAdd }: { result: LolVerification; draft: DraftAccount[]; onAdd: (account: LolVerifiedAccount) => void }) {
  const { stream, preview, hint } = result;
  const age = preview?.ageSeconds !== undefined ? Math.max(1, Math.round(preview.ageSeconds / 60)) : undefined;
  const hinted = hint?.match && hint.champion ? hint.champion.value : undefined;
  return <section className="lol-verify" aria-label="Comprobación en vivo">
    {preview
      ? <figure><img src={preview.dataUrl} alt={`Captura del stream de @${result.channel}`} width={1280} height={720} />
        <figcaption>{stream.title ?? ''}{age ? ` · captura de hace ~${age} min` : ''}</figcaption></figure>
      : <p className="lol-muted">{stream.live ? 'Twitch no dio una captura del stream.' : `@${result.channel} no está en vivo.`}</p>}
    <p className={stream.live && stream.gameId === '21779' ? 'lol-ok' : 'lol-warning'}>
      {stream.live && stream.gameId === '21779' ? <Check size={14} aria-hidden /> : <AlertTriangle size={14} aria-hidden />}
      {stream.live ? `En vivo · ${stream.gameName ?? 'sin categoría'}` : 'Fuera de vivo'}
    </p>
    {hint && <p className="lol-hint-line">
      <Sparkles size={14} aria-hidden />
      {hint.error ? `Sin pista de la IA (${hint.error})`
        : hinted ? `La IA ve a ${hinted} en el stream · ${Math.round((hint.champion?.probability ?? 0) * 100)} %`
        : hint.ownGame?.value === false ? 'La IA no ve una partida propia (puede estar espectando, en un menú o mirando otro stream).'
        : 'Sin pista: la IA no reconoce a ninguno de estos campeones.'}
    </p>}
    <ul className="lol-verify-list">
      {result.accounts.map(account => {
        const added = draft.some(d => keyOf(d) === keyOf(account));
        return <li key={keyOf(account)}>
          {account.game?.championImageUrl && <img src={account.game.championImageUrl} alt="" width={40} height={40} />}
          <span className="lol-candidate-body">
            <span className="lol-account-name">{account.riotId} <small>{account.region}</small></span>
            {account.game ? <span className="lol-playing"><Gamepad2 size={14} aria-hidden /> En partida con {account.game.champion || 'campeón desconocido'} · {queueLabel(account.game.gameType)}</span>
              : <span className="lol-muted">{account.reason}</span>}
            {account.game && hinted && <span className={hinted === account.game.champion ? 'lol-ok' : 'lol-muted'}>{hinted === account.game.champion ? <><Check size={14} aria-hidden /> Coincide con el stream</> : 'No coincide con lo que ve la IA'}</span>}
            {account.game && !account.verified && <span className="lol-warning"><AlertTriangle size={14} aria-hidden /> {account.reason}</span>}
          </span>
          {account.verified && <Button type="button" variant={added ? 'ghost' : 'secondary'} size="sm" disabled={added} onClick={() => onAdd(account)}>{added ? <><Check size={16} aria-hidden />Agregada</> : 'Es esta'}</Button>}
        </li>;
      })}
    </ul>
  </section>;
}

function StreamerForm({ initial, onCancel, onSaved }: { initial?: LolLink; onCancel: () => void; onSaved: () => void }) {
  const [channel, setChannel] = useState(initial?.channel ?? '');
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '');
  const [suggestions, setSuggestions] = useState<TwitchChannelResult[]>([]);
  const [accounts, setAccounts] = useState<DraftAccount[]>(initial?.accounts.map(a => ({ riotId: a.riotId, region: a.region, kept: true, champion: a.verified?.champion })) ?? []);
  const [autoOpen, setAutoOpen] = useState(initial?.autoOpen ?? true);
  const [query, setQuery] = useState('');
  const [region, setRegion] = useState<string>(initial?.accounts[0]?.region ?? 'LAS');
  const [results, setResults] = useState<SearchResult | null>(null);
  const [selected, setSelected] = useState<LolCandidate[]>([]);
  const [verification, setVerification] = useState<LolVerification | null>(null);
  const [busy, setBusy] = useState<'' | 'search' | 'more' | 'verify' | 'save'>('');
  const [error, setError] = useState('');
  const editing = !!initial;
  const login = channel.trim().replace(/^@/, '').toLowerCase();

  useEffect(() => {
    if (editing || login.length < 2 || suggestions.some(s => s.login === login)) { setSuggestions(s => login.length < 2 ? [] : s); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => { searchTwitch(login, controller.signal).then(setSuggestions).catch(() => {}); }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [login, editing, suggestions]);

  const run = async (kind: typeof busy, task: () => Promise<void>) => { setBusy(kind); setError(''); try { await task(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); } };
  const search = (page = 1) => run(page > 1 ? 'more' : 'search', async () => {
    const text = query.trim();
    // A full Riot ID skips the name search: it goes straight to the list to be verified.
    if (text.includes('#')) {
      const profile = await api<LolProfile>('/api/lol/lookup', { body: { riotId: text, region } });
      const candidate: LolCandidate = { riotId: profile.riotId, region: profile.region, level: profile.level, rank: profile.ranks.SOLORANKED, source: 'opgg' };
      setResults({ candidates: [candidate], page: 1, lastPage: 1, total: 1 }); setSelected([candidate]); setVerification(null); return;
    }
    const found = await api<SearchResult>('/api/lol/search', { body: { ...(login ? { channel: login } : {}), name: text, region, page } });
    setResults(prev => page > 1 && prev ? { ...found, candidates: [...prev.candidates, ...found.candidates.filter(c => !prev.candidates.some(p => keyOf(p) === keyOf(c)))] } : found);
    if (page === 1) { setSelected([]); setVerification(null); }
  });
  const toggle = (candidate: LolCandidate) => setSelected(list => list.some(c => keyOf(c) === keyOf(candidate)) ? list.filter(c => keyOf(c) !== keyOf(candidate)) : [...list, candidate].slice(0, 3));
  const verify = () => run('verify', async () => {
    setVerification(await api<LolVerification>('/api/lol/verify', { body: { channel: login, accounts: selected.map(c => ({ riotId: c.riotId, region: c.region })) } }));
  });
  const add = (account: LolVerifiedAccount) => setAccounts(list => list.some(a => keyOf(a) === keyOf(account)) ? list
    : [...list, { riotId: account.riotId, region: account.region, verification: account.verification, champion: account.game?.champion, championImageUrl: account.game?.championImageUrl }].slice(0, 5));
  const save = (event: React.FormEvent) => { event.preventDefault(); void run('save', async () => {
    await api('/api/lol/links', { body: { channel: login, ...(displayName.trim() ? { displayName: displayName.trim() } : {}), autoOpen, accounts: accounts.map(a => ({ riotId: a.riotId, region: a.region, ...(a.verification ? { verification: a.verification } : {}) })) } });
    onSaved();
  }); };
  const blocker = !login ? 'Elegí el canal de Twitch.' : !accounts.length ? 'Agregá al menos una cuenta verificada en vivo.' : '';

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
        <span>{s.displayName}</span><small>@{s.login}{s.live ? ' · en vivo' : ''}</small>{s.login === login && <Check size={16} aria-label="Elegido" />}
      </button></li>)}
    </ul>}
    <label className="lol-field">
      <span>Nombre para mostrar <small>(opcional)</small></span>
      <Input value={displayName} onChange={e => setDisplayName(e.currentTarget.value)} placeholder="Como aparece en el mercado" maxLength={60} />
    </label>

    <fieldset className="lol-field">
      <legend>Cuentas de LoL</legend>
      <p className="lol-hint">Cualquiera de estas cuentas puede decidir el mercado. Cada cuenta nueva se vincula solo si la vemos en partida mientras el canal transmite LoL.</p>
      {accounts.length > 0 && <ul className="lol-accounts">
        {accounts.map((account, index) => <li key={keyOf(account)} className="lol-draft-account">
          <span className="lol-candidate-body">
            <span className="lol-account-name">{account.riotId} <small>{account.region}</small></span>
            {account.verification ? <span className="lol-ok"><Check size={14} aria-hidden /> Verificada en vivo{account.champion ? ` con ${account.champion}` : ''}</span>
              : account.champion ? <span className="lol-ok"><Check size={14} aria-hidden /> Verificada con {account.champion}</span>
              : <span className="lol-muted">Vinculada antes de la verificación en vivo</span>}
          </span>
          <button type="button" className="lol-icon-button" onClick={() => setAccounts(list => list.filter((_, i) => i !== index))} aria-label={`Quitar ${account.riotId}`}><Trash2 size={18} aria-hidden /></button>
        </li>)}
      </ul>}

      {accounts.length < 5 && <div className="lol-search">
        <div className="lol-account-inputs">
          <Input value={query} onChange={e => setQuery(e.currentTarget.value)} placeholder="Nombre que se ve en pantalla" aria-label="Nombre de la cuenta" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void search(); } }} enterKeyHint="search" />
          <select value={region} onChange={e => setRegion(e.currentTarget.value)} aria-label="Región">
            {REGIONS.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <p className="lol-hint">Sin el #tag alcanza. Si lo sabés, escribilo completo (Nombre#TAG). {login ? `También buscamos las cuentas conocidas de @${login}.` : ''}</p>
        <Button type="button" variant="secondary" onClick={() => void search()} loading={busy === 'search'} disabled={!!busy || (!query.trim() && !login)}><Search size={16} aria-hidden />Buscar cuentas</Button>
      </div>}

      {results && <div className="lol-results">
        <p className="lol-muted" role="status">{results.candidates.length ? `${results.total > results.candidates.length ? `${results.candidates.length} de ${results.total}` : results.candidates.length} cuentas. Marcá hasta 3 para comparar en vivo.` : 'No encontramos cuentas con ese nombre en esa región. Probá con otra región o con el nombre exacto.'}</p>
        {results.warning && <p className="lol-muted">{results.warning}</p>}
        <ul className="lol-candidates">
          {results.candidates.map(c => <CandidateRow key={keyOf(c)} candidate={c} selected={selected.some(s => keyOf(s) === keyOf(c))} disabled={selected.length >= 3} onToggle={() => toggle(c)} />)}
        </ul>
        {results.page < results.lastPage && <Button type="button" variant="ghost" size="sm" onClick={() => void search(results.page + 1)} loading={busy === 'more'} disabled={!!busy}>Ver más cuentas</Button>}
        <Button type="button" variant="secondary" onClick={() => void verify()} loading={busy === 'verify'} disabled={!!busy || !selected.length || !login}>
          <Gamepad2 size={16} aria-hidden />{selected.length ? `Comprobar en vivo (${selected.length})` : 'Marcá una cuenta para comprobar'}
        </Button>
        {!login && <p className="lol-hint">Elegí el canal de Twitch para comprobar en vivo.</p>}
      </div>}

      {verification && <VerifyCard result={verification} draft={accounts} onAdd={add} />}
    </fieldset>

    <label className="lol-switch">
      <input type="checkbox" checked={autoOpen} onChange={e => setAutoOpen(e.currentTarget.checked)} />
      <span>Apertura automática <small>Abre un mercado cada vez que el streamer queda fuera de partida.</small></span>
    </label>
    {error && <p className="lol-error" role="alert"><AlertTriangle size={14} aria-hidden /> {error}</p>}
    <div className="lol-bottom-bar">
      {blocker && <p className="lol-bottom-note">{blocker}</p>}
      <Button type="submit" size="lg" loading={busy === 'save'} disabled={!!blocker || (!!busy && busy !== 'save')}>{editing ? 'Guardar cambios' : 'Agregar streamer'}</Button>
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
      <div><h1>Streamers de LoL</h1><p>Mercados en puntos sobre la próxima ranked: si gana y si supera sus kills, muertes y asistencias promedio. Se resuelven con OP.GG.</p></div>
      <button type="button" className="lol-icon-button" onClick={() => void refresh()} aria-label="Actualizar"><RefreshCw size={18} aria-hidden /></button>
    </header>
    {error && <p className="lol-error" role="alert"><AlertTriangle size={14} aria-hidden /> {error}</p>}
    {links === null && !error && <p className="lol-muted" role="status">Cargando…</p>}
    {links?.length === 0 && <p className="lol-empty">Todavía no hay streamers. Agregá uno con su usuario de Twitch y sus cuentas de LoL.</p>}
    <div className="lol-list">
      {links?.map(link => <StreamerCard key={link.channel} link={link} byPrediction={byPrediction}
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
