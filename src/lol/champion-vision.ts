/**
 * AI hint for the operator: which of the given champions does the stream preview show?
 * Uses an OpenCode Go decision model (`gemini-decision-1` by default, design Q8) through
 * the System One endpoint, which Go documents for scripts. Two typed questions: whether
 * the frame shows the streamer's own game (not spectating, a menu or another stream) and
 * which champion — only among the in-game candidates' champions, plus `none`.
 * The image is sent once and never stored. Any failure is a missing hint, never a block.
 */
export type HintAnswer<T> = { value: T; probability?: number };
export type ChampionHint = {
  ownGame?: HintAnswer<boolean>;
  champion?: HintAnswer<string>;
  /** True when own game and a candidate champion clear the probability threshold. */
  match?: boolean;
  model?: string;
  error?: string;
};

export const DEFAULT_VISION_MODEL = 'gemini-decision-1';
export const NONE = 'none';
const ENDPOINT = 'https://opencode.ai/inference/go/systemone/v1/systemone';

/** Criteria ids must be plain keys; champion names like "Kai'Sa" or "Dr. Mundo" map back by index. */
export function visionRequest(model: string, imageDataUrl: string, champions: string[]) {
  const criteria: Record<string, string> = Object.fromEntries(champions.map((name, i) => [`c${i}`, `El jugador controla a ${name}`]));
  criteria[NONE] = 'No se ve un HUD de jugador o el campeón no es ninguno de estos';
  return {
    model,
    state: [
      { type: 'text', text: 'Captura reciente de un stream de Twitch de League of Legends.' },
      { type: 'image_url', image_url: { url: imageDataUrl } },
    ],
    questions: {
      own_game: {
        type: 'noul',
        instructions: '¿La imagen muestra al streamer jugando su propia partida (HUD de jugador abajo al centro con retrato, habilidades, nivel y oro. El color de la barra de vida es una pista secundaria), y no espectando, en una repetición, en el menú o mirando otro stream?',
      },
      champion: {
        type: 'choice',
        instructions: '¿Qué campeón controla el jugador? Mirá el retrato redondo del HUD abajo al centro y cruzalo con las habilidades y el personaje en pantalla. El chat puede corroborar el campeón; no uses el nombre de un aliado ni el chat de Twitch.',
        criteria,
      },
    },
  };
}

/**
 * Reads System One answers. Real shape (2026-12-02):
 * `{answers:{own_game:{type:'noul',noul:0.71,confidence:0.71}, champion:{type:'choice',choice:'c0',probabilities:{c0:0.64,…},confidence:0.64}}}`
 * where `noul` is the probability of "yes". `{value, probability}` objects and bare values are accepted too.
 */
export function parseVisionAnswer(json: unknown, champions: string[], minProbability: number): ChampionHint {
  const root = json as { answers?: Record<string, unknown>; results?: Record<string, unknown> } & Record<string, unknown>;
  const answers = (root?.answers ?? root?.results ?? root) as Record<string, unknown>;
  const read = (raw: unknown): HintAnswer<unknown> | undefined => {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object') return { value: raw };
    const r = raw as { value?: unknown; probability?: unknown; confidence?: unknown; noul?: unknown; choice?: unknown; probabilities?: Record<string, unknown> };
    if (typeof r.noul === 'number') return { value: r.noul >= 0.5, probability: r.noul >= 0.5 ? r.noul : 1 - r.noul };
    if (typeof r.choice === 'string') {
      const p = r.probabilities?.[r.choice];
      return { value: r.choice, ...(typeof p === 'number' ? { probability: p } : typeof r.confidence === 'number' ? { probability: r.confidence } : {}) };
    }
    if ('value' in r) {
      const probability = typeof r.probability === 'number' ? r.probability : typeof r.confidence === 'number' ? r.confidence : undefined;
      return { value: r.value, ...(probability === undefined ? {} : { probability }) };
    }
    return undefined;
  };
  const own = read(answers?.own_game), pick = read(answers?.champion);
  if (!own && !pick) throw new Error('El modelo no devolvió respuestas.');
  const ownValue = typeof own?.value === 'boolean' ? own.value : typeof own?.value === 'string' ? ['yes', 'true', 'sí', 'si'].includes(own.value.toLowerCase()) : undefined;
  const index = typeof pick?.value === 'string' && /^c\d+$/.test(pick.value) ? Number(pick.value.slice(1)) : -1;
  const champion = index >= 0 && index < champions.length ? champions[index] : NONE;
  const hint: ChampionHint = {
    ...(ownValue === undefined ? {} : { ownGame: { value: ownValue, ...(own?.probability === undefined ? {} : { probability: own.probability }) } }),
    ...(pick ? { champion: { value: champion, ...(pick.probability === undefined ? {} : { probability: pick.probability }) } } : {}),
  };
  hint.match = ownValue === true && champion !== NONE && (pick?.probability ?? 0) >= minProbability && (own?.probability ?? 1) >= 0.5;
  return hint;
}

export class ChampionVision {
  constructor(private readonly options: { apiKey: string; model?: string; minProbability?: number; transport?: typeof fetch; timeoutMs?: number }) {}
  get model() { return this.options.model || DEFAULT_VISION_MODEL; }
  async check(imageDataUrl: string, champions: string[]): Promise<ChampionHint> {
    if (!champions.length) return { error: 'No hay campeones para comparar.' };
    const transport = this.options.transport ?? fetch;
    let response: Response;
    try {
      response = await transport(ENDPOINT, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.options.apiKey}`, 'content-type': 'application/json', 'user-agent': 'plot-lol-verify/0.1' },
        body: JSON.stringify(visionRequest(this.model, imageDataUrl, champions)),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch { return { model: this.model, error: 'El modelo no respondió a tiempo.' }; }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      return { model: this.model, error: `El modelo respondió HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}.` };
    }
    try { return { model: this.model, ...parseVisionAnswer(await response.json(), champions, this.options.minProbability ?? 0.6) }; }
    catch (error) { return { model: this.model, error: (error as Error).message }; }
  }
}
