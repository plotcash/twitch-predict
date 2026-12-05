---
task: issue-111-byte-incentives
type: spec-tecnica
fuente: 03-design-discussion-byte-incentives.md, 04-spec-funcional.md
---

# Spec técnica · Incentivos de Byte en la UI (issue #111)

## 1. Forma de los datos (resumen; detalle y alternativas en 03 §Proposed End State Architecture)

Dos formas consideradas para cruzar proveedor → API → UI:
- **A (elegida):** la lectura viaja dentro de `MarketView.incentives` y del feed `GET /markets` que la UI ya consulta cada 10 s; la escritura es un objeto opcional `MarketProvider.incentives?: IncentiveCapability` con `quote`, `invoke` y `registerPending`.
- **B:** `incentives?(market)` + endpoint de lectura propio y consulta por mercado desde la UI.

Se elige A: un solo dueño por estado (el feed para lo que se ve, `plot_managed_intents` para el aporte en curso, `plot_byte_incentives` para el registro, `plot_twitch_markets.backed_outcome` para la opción respaldable) y quien llama sabe menos (la tarjeta lee `market.incentives`; la pantalla solo pasa `onAddIncentive`). `ProviderAction` y el `invoke` de apuestas de Byte no cambian.

Opción respaldable: (1) columna escrita al crear (elegida) vs. (2) derivarla al leer desde varias tablas. (1) deja un solo dueño y el builder la valida en la misma consulta que ya ve si el mercado está abierto.

## 2. Tipos e interfaces

### 2.1 `src/markets/provider.ts`
```ts
/** Amounts in base units of the market asset (USDC: 6 decimals) as decimal strings. backers null = unknown, never shown. */
export type MarketIncentive={outcomeId:string;amount:string;backers:number|null;goal?:string};
export type IncentiveQuote={outcomeId:string;open:boolean;minUnits:string;maxUnits:string;deadline:string /* ISO */};
export type IncentiveAction='incentive.prepare'|'incentive.get'|'incentive.submit'|'incentive.reconcile'|'incentive.broadcast';
export type IncentiveRegistration='prepared'|'pending'|'registered'|'rejected';
export interface IncentiveCapability {
  quote(actor:MarketActor,market:MarketReference,outcomeId:string):Promise<IncentiveQuote>;
  invoke(action:IncentiveAction,actor:MarketActor,input:ProviderInput):Promise<unknown>;
  registerPending(canRun:()=>Promise<boolean>):Promise<void>;
}
// MarketView gains:   incentives?:MarketIncentive[]     (absent = unknown)
// MarketProvider gains: incentives?:IncentiveCapability  (absent = PLOT, or PLOT_BYTE_INCENTIVES unset)
```
`src/ui/components/optimistic-incentive.tsx` deja de declarar `MarketIncentive` y hace `export type {MarketIncentive} from '../../markets/provider.js'`.

### 2.2 `src/plot/plot-read-client.ts`
```ts
export type PlotIncentives={canAdd:boolean;backedOutcomeId:string|null;options:MarketIncentive[]};
// PlotReadMarket gains: incentives?:PlotIncentives|null
```
`parsePlotMarkets` agrega `parseIncentives(v, optionIds)`: `record`, `canAdd` boolean, `backedOutcomeId` null o id de una opción del mercado, `options` array de `{outcomeId ∈ optionIds (sin repetir), amount u64 string, backers null|entero ≥ 0}`. Cualquier otra cosa → `null` (oculta el bounty, nunca el mercado).

### 2.3 `src/plot/plot-intent-client.ts` y `src/plot/sponsor.ts`
- `PlotOperation` y `SponsorOperation` suman `'add_incentive'`. `validateRequest` de `PlotIntentController` no cambia (solo PLOT); `ManagedIntents.fundRent` ya se limita a `place_prediction`.

### 2.4 `src/markets/byte/incentive.ts` (nuevo, sin dependencias de Node: lo importan servidor y navegador)
```ts
export const BYTE_ESCROW='BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ';
export const BYTE_INCENTIVES_PATH=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/incentive-intents`;
export const TRANSFER_CHECKED=12;
/** Tokenkeg transferChecked: data [12, u64le(units), 6]; keys ATA(wallet) W · USDC mint R · ATA(BYTE_ESCROW) W · wallet S. */
export function buildByteIncentiveTransfer(p:{wallet:string;units:bigint}):TransactionInstruction;
export function decodeByteIncentiveTransfer(ix:{programId:string;accounts:{pubkey:string;isSigner:boolean}[];data:string}):{wallet:string;units:bigint}; // throws on any difference
/** Client check before signing: exact program, accounts, mint, escrow, decimals and amount of the request. */
export function validateByteIncentive(ix:ManagedInstruction,request:PlotRequest):void; // throws Error('Invalid Byte bounty.')
```
Usa `associatedTokenAddress`, `BYTE_USDC_MINT`, `BYTE_TOKEN_PROGRAM`, `BYTE_USDC_DECIMALS` de `program.ts`. Sin `zod` (hoy solo lo usa el servidor). El esquema del pedido vive en `src/markets/byte/incentives.ts` (servidor):
```ts
export const byteIncentiveRequest=z.object({wallet:z.string(),operation:z.literal('add_incentive'),parameters:z.object({
  marketIdentity:z.string().regex(/^[a-f0-9]{64}$/),option:z.number().int().min(0).max(5),amount:/* u64 > 0, como bet-builder */}).strict()}).strict();
```

### 2.5 `src/markets/byte/partner-client.ts` (solo agregados)
```ts
export type ByteIncentives={totals:bigint[];backers:number[]|null};
// ByteMarket gains: incentives:ByteIncentives|null
// ByteConfig gains: escrow:string|null      (configSchema: sol.escrow: address.optional())
export type ByteIncentiveQuote={open:boolean;min:bigint;room:bigint;max:bigint|null;deadline:number /* ms */};
incentiveQuote(pm:string,option:number):Promise<ByteIncentiveQuote>;   // GET /api/predictions/{pm}/incentive-quote?option={i}&bet=0, authenticated:false, sin caché
addIncentive(pm:string,body:{option:number;tx:string},o:{idempotencyKey:string}):Promise<void>; // POST /api/partner/markets/{pm}/incentives, Bearer
```
- `parseMarket` lee `incentiveTotals` e `incentives` **aparte** con `safeParse`: `incentiveTotals` = array de `amount` de largo `options.length`; si falta o no cumple → `incentives:null`. `backers`: si `incentives` es un array de objetos con `option` entero en rango, conteo por opción; si no, `null`. Nunca hace fallar el mercado (las apuestas siguen).
- Esquema del quote: `{open:boolean,min:amount,room:amount,max:amount.nullable().optional(),deadline:int ≥ 0,reason?:string}`; `reason` se descarta. Inválido → `ByteError('ambiguous')`.
- Errores igual que hoy (`ByteError` rejected/ambiguous, sin reenviar cuerpos).

## 3. Datos y migraciones

### 3.1 `migrations/021-market-backed-outcome.sql` (base de la app)
```sql
-- The option viewers can back with a bounty (#111). NULL: none, so no Add. Older code never names it and writes NULL.
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS backed_outcome text;
ALTER TABLE plot_private.plot_twitch_markets DROP CONSTRAINT IF EXISTS plot_twitch_markets_backed_outcome;
ALTER TABLE plot_private.plot_twitch_markets ADD CONSTRAINT plot_twitch_markets_backed_outcome
  CHECK (backed_outcome IS NULL OR outcomes ? backed_outcome);
-- Open LoL markets: the streamer's positive achievement (fewer deaths is the second option).
UPDATE plot_private.plot_twitch_markets m
SET backed_outcome = CASE l.metric WHEN 'deaths' THEN '1' ELSE '0' END
FROM plot_private.lol_market_resolution l
WHERE l.namespace=m.namespace AND l.broadcaster=m.broadcaster AND l.prediction=m.prediction
  AND m.backed_outcome IS NULL AND m.chain_settled_at IS NULL
  AND m.outcomes ? (CASE l.metric WHEN 'deaths' THEN '1' ELSE '0' END);
```
Compatibilidad: columna nullable sin default; el `INSERT` del código anterior no la nombra; el `ON CONFLICT … WHERE` anterior no la compara. Un rollback de código no necesita deshacerla.

### 3.2 `migrations/022-plot-byte-incentives.sql` (base del sponsor; `migrate()` también la aplica en la app, como 007, sin efecto)
```sql
CREATE TABLE IF NOT EXISTS plot_byte_incentives (
  intent_id uuid PRIMARY KEY,               -- plot_managed_intents.id
  broadcaster text NOT NULL, prediction text NOT NULL, pm text NOT NULL,
  option smallint NOT NULL CHECK (option BETWEEN 0 AND 5),
  units bigint NOT NULL CHECK (units > 0), wallet text NOT NULL,
  signature text UNIQUE,
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','pending','registered','rejected')),
  attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text, created_at timestamptz NOT NULL DEFAULT now(), registered_at timestamptz
);
CREATE INDEX IF NOT EXISTS plot_byte_incentives_due ON plot_byte_incentives (next_attempt_at) WHERE status IN ('prepared','pending');
REVOKE ALL ON plot_byte_incentives FROM PUBLIC;
```
`initializeManagedIntents` (`src/cloud/plot/managed-intents.ts`) aplica también `022-plot-byte-incentives.sql`, dentro del mismo lock. `last_error` guarda solo un código propio (`http_4xx`, `http_5xx`, `timeout`, `attempts_exhausted`), nunca texto de Byte.

### 3.3 Escritura de `backed_outcome`
- `TwitchProjection.register` (`src/cloud/plot/twitch.ts`): input `backedOutcome?:string|null`; lo valida contra `outcomes` (si no está → `Error('Invalid backed outcome')`); lo inserta como columna 15; agrega `AND plot_twitch_markets.backed_outcome IS NOT DISTINCT FROM excluded.backed_outcome` al `WHERE` del `ON CONFLICT`.
- `createMarketInput` (`src/cloud/create-market.ts`): `backedOption: z.union([z.literal(0),z.literal(1)]).optional()`; `reserveMarket` pasa `backedOutcome: input.backedOption===undefined?null:String(input.backedOption)`.
- `rankedTemplates` (`src/cloud/lol-creation.ts`): cada plantilla lleva `backedOption`: win 0, kills 0, assists 0, deaths 1 (`const BACKED={win:0,kills:0,assists:0,deaths:1} as const`). El `input` que va a `register` lo incluye, y el `intentId` no cambia.
- `POST /api/plot/v1/markets` (Twitch nativo) y Helix: sin cambios → `NULL`.

### 3.4 Lectura (`src/markets/read.ts`)
`SELECT market.*` ya trae `backed_outcome`. Cada fila agrega:
```ts
incentives: chain?.incentives ? {canAdd:!!provider?.incentives&&row.backed_outcome!==null,backedOutcomeId:row.backed_outcome??null,options:chain.incentives} : null
```

## 4. Servidor

### 4.1 `byte-provider.ts` (solo agregados)
- `marketView`: suma `incentives: market.incentives ? outcomes.map((id,i)=>({outcomeId:id,amount:market.incentives.totals[i].toString(),backers:market.incentives.backers?.[i]??null})) : undefined`.
- Objeto devuelto: `incentives: d.env.PLOT_BYTE_INCENTIVES==='1' ? byteIncentives({database,sponsorPool,partner,connection,lifecycle,accounts,analytics,recovery:runtime.managedRecovery,now:d.now}) : undefined`.
- El resto del adapter (creación, `invoke` de apuestas, liquidación, `fundingTarget`) no cambia.

### 4.2 `src/markets/byte/incentives.ts` (nuevo): `byteIncentives(deps):IncentiveCapability`
- `managed=new ManagedIntents(sponsorPool,buildByteIncentive(deps),connection,new PublicKey(BYTE_TOKEN_PROGRAM),120_000,undefined,deps.recovery)`.
- `bound(marketIdentity)`: misma consulta que `bet-builder` (`phase='open' AND closes_at>now()+15s AND provider_market_id IS NOT NULL`, `provider_id=BYTE_PROVIDER_ID`) más `backed_outcome`; luego `partner.market(pm)` con `status==='open'` y `closeMs>now+15s`. Si no → 409 `market_closed` `This market is closed.`. Byte caído → 503 `byte_unavailable`.
- **`quote(actor, market, outcomeId)`**: `accounts.me` ya lo hizo el router; resuelve fila por broadcaster/prediction. Mercado cerrado, opción ≠ `backed_outcome` o `NULL` → `{open:false,…}` con `minUnits:'0',maxUnits:'0',deadline:now`. Si no, `partner.incentiveQuote(pm, index)`; `open = q.open && q.deadline > now+135_000`; `maxUnits = q.max ?? q.room`. Byte caído → 503.
- **`buildByteIncentive`** (`SponsorDependencies['build']`), en este orden: `byteIncentiveRequest.parse` → `bound` → opción = índice de `backed_outcome` en `outcomes` (si no, 422 `not_backable` `This option does not take bounties.`) → `partner.config()`: `escrow !== BYTE_ESCROW` o `mismatch` → 503 `incentives_paused` `Bounties are paused. Nothing was charged.` → `connection.getAccountInfo(ATA(BYTE_ESCROW))` null → 503 `incentives_paused` → `partner.incentiveQuote`: `!open` o `deadline ≤ now+135_000` → 409 `incentives_closed` `Bounties are closed for this market.` → `units<min` 422 `below_min` `Minimum bounty is X USDC.`; `units>(max??room)` 422 `above_max` `Maximum bounty is X USDC.` → `{transaction:new Transaction().add(buildByteIncentiveTransfer({wallet,units})),lastValidBlockHeight:0,newAccounts:0,rentLamports:0n}`.
- **`invoke`**:
  - Siempre: `requireWallet` (como Byte: `accounts.ownsWallet` o 403 `Wallet no longer linked`).
  - `incentive.prepare`: 403 `Streamer accounts cannot add bounties` si `actor.isStreamer`; `parsed.wallet!==wallet` → 403 `Wallet mismatch`; `key` = `Idempotency-Key` (1–128); owner por `recoverIntentOwner` como en apuestas; `intent=await managed.prepare(...)`; luego `INSERT INTO plot_byte_incentives(intent_id,broadcaster,prediction,pm,option,units,wallet) … ON CONFLICT (intent_id) DO NOTHING`; devuelve `intent`. `Error('Idempotency conflict')` → 409 `idempotency_conflict`.
  - `ownIncentive(wallet,id)`: `plot_managed_intents` con `id`, `wallet`, `program_id=BYTE_TOKEN_PROGRAM`, `operation='add_incentive'`, join a `plot_byte_incentives`; si no → 404.
  - `incentive.get`: `{...managed.getIntent(), registration}`.
  - `incentive.submit {signature}`: si la tx existe con `meta.err` y por lo demás coincide (patrón `failedOnChain`, sin cuenta `bet`) → intención `failed`, `{signature,status:'failed',registration:'prepared'}`. Intención `prepared` sin firma, vencida hace > 3 min y `getSignatureStatuses([signature],{searchTransactionHistory:true})` vacío → `failed`. Si no: `managed.submit` (verifica on-chain, CA-16) → `UPDATE plot_byte_incentives SET status='pending',signature=$2,next_attempt_at=now() WHERE intent_id=$1 AND status='prepared'` → `registerOne(intentId)` → `{signature,status,registration}`.
  - `incentive.reconcile`: `managed.reconcile` (con `recovery` de Crossmint) y, si quedó `submitted|confirmed`, el mismo paso a `pending` + `registerOne`; devuelve como `get`.
  - `incentive.broadcast {transaction}`: misma verificación de bytes que `broadcast` de apuestas (fee payer = wallet, una instrucción idéntica a la guardada, firmas válidas), con textos "bounty": 409 `This bounty expired. Nothing was charged.`, 422 `The signed transaction does not match the prepared bounty.`, 422 `preflight_rejected` `The network rejected this bounty. Nothing was charged.`. Se copia (~20 líneas) en vez de tocar la función de apuestas.
- **`registerOne(intentId)`** (sin lock durante HTTP): `UPDATE plot_byte_incentives SET attempts=attempts+1,next_attempt_at=now()+LEAST(30*2^attempts,3600)*interval '1 second' WHERE intent_id=$1 AND status='pending' AND next_attempt_at<=now() RETURNING *`. Sin fila → no hace nada (otra llamada lo tiene, o ya terminó). Con fila: `partner.addIncentive(pm,{option,tx:signature},{idempotencyKey:intentId})` → `registered`, `registered_at=now()`. `ByteError rejected` → `rejected`, `last_error='http_4xx'`, alerta. Ambiguo → sigue `pending`; si `attempts>=10` → `rejected`, `last_error='attempts_exhausted'`, alerta.
- **Alerta**: `console.error(JSON.stringify({event:'byte_incentive_rejected',broadcaster,prediction,pm,intent:intentId,reason:last_error}))` y `analytics?.fact('incentive_rejected',marketFact({broadcaster,prediction}))` (se suma `incentive_rejected:MarketFact` a `FactEvents` en `src/analytics/events.ts`).
- **`registerPending(canRun)`**: hasta 20 filas, por orden de creación: `(b.status='prepared' AND i.status IN ('submitted','confirmed') AND i.signature IS NOT NULL)` → pasa a `pending` con esa firma; `(b.status='pending' AND b.next_attempt_at<=now())` → `registerOne`. Así un aporte que entró por otra ruta (recovery de Crossmint, reconcile PLOT) igual se registra.

### 4.3 Rutas (`src/cloud/provider-router.ts`)
```ts
const incentivesOf=(target:MarketProvider)=>{if(!target.incentives)throw new ProviderError('Bounties are not available for this market.',404,'incentives_unavailable');return target.incentives;};
router.get('/markets/:broadcaster/:prediction/incentive-quote', /* actor() (401), marketParams, option=z.string().min(1).max(128) */
  async(req,res)=>{…res.json(await incentivesOf((await providers.forMarket(database,m.broadcaster,m.prediction)).provider).quote(user,m,option));});
const incentiveIntents='/providers/:providerId/incentive-intents';
router.post(incentiveIntents,incentive('incentive.prepare'));
router.get(`${incentiveIntents}/:id`,incentive('incentive.get'));
router.post(`${incentiveIntents}/:id/submit`,incentive('incentive.submit'));
router.post(`${incentiveIntents}/:id/reconcile`,incentive('incentive.reconcile'));
router.post(`${incentiveIntents}/:id/broadcast`,incentive('incentive.broadcast'));
```
`incentive(action)`: igual que `invoke` (sesión 401, `user.wallet` o 403 `Wallet not verified`, `Idempotency-Key`, `respondError`) pero `providers.get(:providerId)` → `incentivesOf(target).invoke(action,user,{id,key,body})`. Las rutas existentes no cambian.

### 4.4 Worker (`src/cloud/worker.ts`)
```ts
const byte=(()=>{try{return providers.get(BYTE_PROVIDER_ID);}catch{return null;}})();
...(byte?.incentives?[loop('byte-incentive-worker',canRun=>byte.incentives!.registerPending(canRun))]:[]),
```

## 5. Cliente

### 5.1 `src/plot/client-controller.ts`
- En `loginWithSession`, si hay `byteClient` (gestionada o `PhantomInstructionClient(signer,transport,wallet,BYTE_INCENTIVES_PATH)` — otra instancia con la ruta de incentivos): `this.bounty=new ManagedIntentClient(stateStore,transport,`${scope}.${BYTE_PROVIDER_ID}.incentive`,wallet,client,validateByteIncentive,BYTE_INCENTIVES_PATH)`. Estado aparte del de apuestas: no entra en `lanes` ni en `currentIntent`.
- Métodos nuevos:
```ts
incentiveAvailable(marketId:string):boolean;   // market.incentives?.canAdd && market abierto (marketOpen) && this.bounty !== null && !readOnly
incentiveQuote(marketId:string,outcomeId:string):Promise<IncentiveQuote>; // GET /api/plot/v1/markets/:b/:p/incentive-quote?option=
addIncentive(input:{marketId:string;outcomeId:string;amount:string},onSigned?:()=>void):Promise<{registration:IncentiveRegistration|'failed'}>;
```
- `addIncentive`: estado previo `submitting|submitted` → `bounty.reconcile()`; si sigue así → `Error(T-pending-op)`. `start(randomId(), {wallet, operation:'add_incentive', parameters:{marketIdentity, option:<optionIndex de outcomeId>, amount}})` → `signAndSubmit(onSigned)` → `GET ${BYTE_INCENTIVES_PATH}/${id}` → `registration` (`failed` si la intención falló). Al terminar, `refresh()` (para totales y saldo).
- Mapeo de errores de transporte (mensaje termina en `(NNN).`): prepare 409 → T-closed; 422 → `Could not prepare your bounty. Nothing was charged.`; 503 → T-unavailable; `Invalid Byte bounty.` (validación local, CA-13) → `Could not prepare your bounty. Nothing was charged.`; quote 503 → T-unavailable. `NotSubmittedError` conserva su texto.

### 5.2 `src/ui/components/optimistic-incentive.tsx`
- `IncentiveBar({incentive,outcomeTitle,paidBy,asset,management,onAdd})`: `channel` → `paidBy`; nota T-bar-note / T-bar-note-empty; la nota `management` no cambia (usa `backers??0`).
- `IncentiveSheet({title,outcomeTitle,paidBy,incentive,asset,balance,quote:IncentiveQuote|null,quoteError:string|null,busy,onClose,onAdd})`: muestra T-sheet-limits; `quick=['5','10','25']` filtrados a `[min,max]`; valida min/max/saldo (T-min/T-max/T-balance) antes de llamar `onAdd`; resumen T-sheet-win/T-sheet-else; botón deshabilitado sin quote; `quote.open===false` → alerta T-closed y sin confirmar; `quoteError` → alerta. Sheet con `padding-bottom: max(16px, env(safe-area-inset-bottom))` (ya en `.phone-sheet` si existe; si no, en `.phone-incentive-sheet`).
- `IncentiveResult({incentive,outcomeTitle,paidBy,winnerId,canceled,asset})`: monto 0 → null; `canceled` → T-res-void; si no, sin `winnerId` → null; ganó → T-res-paid (icono Check); perdió → T-res-lost (icono X); fila Backers solo si `backers!==null`.
- Helper exportado `shownIncentives(market):{incentive,label,backed}[]`: opciones con monto > 0, más la respaldable con monto 0 si `canAdd`; en el orden de `market.options`.

### 5.3 Tarjetas
- `plot-market-card.tsx`: se quita la prop `incentive`; `onAddIncentive?:(outcomeId:string)=>void`. `settled = chainStatus resolved|canceled`. Abierto/cerrado → `IncentiveBar` por `shownIncentives`, Add solo en `backed && ready && enabled && market.incentives?.canAdd && onAddIncentive`. Resuelto/anulado → `IncentiveResult` por opción con monto > 0. `paidBy=market.venue?.by??'Byte'`.
- `plot-resolution-card.tsx`: se quita la prop `incentive`; con `ended` (resuelto **o** anulado) muestra `IncentiveResult` por opción con monto > 0, antes de `section.resolution-personal`, dentro de un `<section aria-label="Bounty result">`.
- `plot-market-panel.tsx`: estado `bounty:{marketId,outcomeId}|null` y `bountyNote:{marketId,text}|null`. `onAddIncentive` solo si `controller.incentiveAvailable(m.id)` y mismo `enabled` que apuestas. Al abrir: `incentiveQuote`. Confirmar: cierra el sheet, `run(()=>controller.addIncentive(...))`, nota T-progress en la tarjeta (`BusyNote`) y luego T-added / T-registering / T-rejected en `<p role="status">` dentro de la tarjeta; errores por el `ErrorState` existente. `run` ya evita doble toque (`working` ref).
- `streamer-app.tsx`: sin cambios de código (la tarjeta lee `market.incentives`, sin `onAddIncentive` → sin Add).

### 5.4 Composer (`src/ui/proposals-ui.tsx`, `src/ui/plot-streamer-manager.tsx`)
- `MarketComposer`: estado `backed` (0 por defecto); `<fieldset><legend>Bounty option</legend>` con dos `<label className="composer-backed">` + `input type="radio" name="backed"` (texto = opción o `Option N`), `min-height:44px` en el label, y `<p className="fine">` T-composer-help. `onSubmit` recibe `backedOption`. Se resetea a 0 tras publicar.
- `plot-streamer-manager.tsx` ya manda `{...input,intentId}`: no cambia salvo el tipo.

## 6. Seguridad
- El destino de los fondos es una constante (`BYTE_ESCROW`), no un dato de Byte: si `/api/bets/open` dice otro escrow, se pausa (503). El cliente vuelve a validar programa, cuentas, mint, decimales y monto antes de firmar (CA-13); el servidor verifica la tx confirmada contra la instrucción guardada (CA-16).
- Solo la wallet del usuario firma; Plot no custodia USDC. La key de partner solo vive en el servidor y nunca se loguea; los cuerpos de Byte nunca se reenvían ni se guardan.
- Sesión obligatoria en quote e intenciones (el quote no se vuelve un proxy abierto a Byte). Streamers no aportan (no se pagan a sí mismos).
- Idempotencia: `(user_id, idempotency_key)` + `request_hash`; firma única en `plot_managed_intents`; registro con lease por `next_attempt_at` y `idempotency-key` = id de intención ante Byte.
- Apagado por defecto (`PLOT_BYTE_INCENTIVES`), y el rechazo deja alerta para devolución manual (Q1).

## 7. Archivos

| Archivo | Cambio |
|---|---|
| `migrations/021-market-backed-outcome.sql` | nuevo (§3.1) |
| `migrations/022-plot-byte-incentives.sql` | nuevo (§3.2) |
| `src/cloud/plot/managed-intents.ts` | `initializeManagedIntents` aplica 022 |
| `src/cloud/plot/twitch.ts` | `register` con `backedOutcome` |
| `src/cloud/create-market.ts` | `backedOption` |
| `src/cloud/lol-creation.ts` | `backedOption` por plantilla |
| `src/markets/provider.ts` | tipos §2.1 |
| `src/markets/read.ts` | `incentives` por fila |
| `src/markets/byte/partner-client.ts` | §2.5 |
| `src/markets/byte/incentive.ts` | nuevo §2.4 |
| `src/markets/byte/incentives.ts` | nuevo §4.2 |
| `src/markets/byte-provider.ts` | `marketView.incentives` + `incentives` |
| `src/cloud/provider-router.ts` | rutas §4.3 |
| `src/cloud/worker.ts` | loop §4.4 |
| `src/analytics/events.ts` | `incentive_rejected` |
| `src/plot/sponsor.ts`, `src/plot/plot-intent-client.ts` | operación `add_incentive` |
| `src/plot/plot-read-client.ts` | `PlotIncentives` + parse |
| `src/plot/client-controller.ts` | §5.1 |
| `src/ui/components/optimistic-incentive.tsx` | §5.2 |
| `src/ui/components/plot-market-card.tsx`, `plot-resolution-card.tsx` | §5.3 |
| `src/ui/plot-market-panel.tsx` | §5.3 |
| `src/ui/proposals-ui.tsx`, `src/ui/plot-streamer-manager.tsx` | §5.4 |
| `public/mobile-app.css` | `.composer-backed` 44 px; ajustes del sheet si hacen falta |
| `scripts/byte-devnet-evidence.ts` | paso `--incentive` |
| `docs/deployment/byte-usdc.md`, `DESIGN.md` §6, `BYTE_MARKETS.md` (párrafo) | CA-22 |
| tests (§8) | nuevos y extendidos |

No se tocan: `.github/workflows/`, `bet-builder.ts`, `lifecycle.ts`, `payout.ts`, el `invoke` y `broadcast` de apuestas en `byte-provider.ts`.

## 8. Tests: CA → caso

Unitarios con `node:test` (`bash scripts/with-postgres.sh npm test`); los de Postgres usan `withDatabase` + `cloudApp` real + `byteFixture()` como `tests/byte-bet-intents.test.ts`. `tests/fixtures/byte-transport.ts` gana: `FixtureMarket.incentiveTotals?`/`incentives?`, `sol.escrow` en `/api/bets/open`, `GET /api/predictions/:pm/incentive-quote` desde `state.quote` (o 503), `POST /api/partner/markets/:pm/incentives` con contador `state.incentiveCalls` y respuesta configurable (`ok`|`timeout`|`500`|`400`), y en `connection` la cuenta ATA del escrow y transacciones `transferChecked` simuladas (top-level y `swigExecution`).

E2E Playwright a 360×800 y 320×740 con `reducedMotion:'reduce'` (`INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test`). `tests/byte-incentives.e2e.ts` nuevo: compila `tests/fixtures/byte-market-harness.tsx` igual que `tests/byte-usdc-bet.e2e.ts` y copia su `open()`/`fits()` con rutas propias: `/markets`, `/account`, `/api/managed-wallet/**`, `GET …/incentive-quote` (de `state.quote`, 503 o `open:false`), `POST /providers/byte-usdc-devnet/incentive-intents` (arma `buildByteIncentiveTransfer`, `state.tamper` suma 1 al monto, cuenta `state.prepares`), `…/:id/submit` (suma el aporte a `state.markets[0].incentives`), `GET …/:id` (`registration` de `state.registration`). Las capturas van a `test.info().outputPath`.

| CA | Archivo | Caso |
|---|---|---|
| CA-1 | `tests/plot-manager-layout.e2e.ts` | `bounty option picker at 360 and 320`: radios ≥ 44 px, opción 1 marcada, elegir la 2 → cuerpo de `/api/plot/manage/create` con `backedOption:1`; sin tocar → `0` |
| CA-1 | `tests/market-backed-outcome.test.ts` | `streamer market stores the chosen backed outcome` (`registerMarket` con `backedOption:1` → `backed_outcome='1'`; sin `backedOption`, llamada directa a la API → `NULL`; reintento con el mismo `intentId` y otro `backedOption` → `Market conflict`) y `createMarketInput rejects backedOption 2` |
| CA-2 | `tests/market-backed-outcome.test.ts` | `LoL templates back Win, Over kills, Over assists and Under deaths` (`rankedTemplates` con 3+ partidas) |
| CA-3 | `tests/byte-incentive-intents.test.ts` | `prepare on a market without backed outcome or on the other option is 422 not_backable and stores nothing` |
| CA-3 | `tests/optimistic-incentive.test.ts` | `no backed option: amounts above 0 without Add` |
| CA-4 | `tests/market-backed-outcome.test.ts` | `migration 021 keeps the previous INSERT working and backfills open LoL markets` (INSERT con la lista de columnas anterior → `NULL`; LoL deaths → `'1'`, win → `'0'`; mercado liquidado sin tocar) |
| CA-5 | `tests/byte-incentive-read.test.ts` | `PLOT markets read incentives null` y `incentive routes on PLOT answer 404 incentives_unavailable` |
| CA-5 | `tests/byte-incentives.e2e.ts` | `PLOT market and market without backed option show no Add` |
| CA-6 | `tests/byte-incentive-read.test.ts` | `partner market maps incentiveTotals to outcomes in base units with backers` y `read.ts exposes canAdd and backedOutcomeId` |
| CA-6 | `tests/optimistic-incentive.test.ts` | `open bounty copy is neutral, in USDC, before the options` y `zero on the backed option says Be the first only when canAdd` |
| CA-7 | `tests/byte-incentive-read.test.ts` | `missing, short or malformed incentiveTotals leave incentives null and the market bettable` |
| CA-7 | `tests/plot-read-client.test.ts` | `unexpected incentives hide the bounty, not the market` |
| CA-8 | `tests/optimistic-incentive.test.ts` | `Add only on the backed option when canAdd, open and enabled` (cerrado, `canAdd:false`, `enabled:false` → sin Add) |
| CA-8 | `tests/byte-incentive-read.test.ts` | `without PLOT_BYTE_INCENTIVES the provider has no incentives and canAdd is false` |
| CA-9, CA-11, CA-21 | `tests/byte-incentives.e2e.ts` | `bounty shows per option and adds with the managed wallet (360/320)`: bloque y monto, Add ≥ 44 px, sheet con límites y saldo, quick filtrados, confirm abajo, `fits()`, una instrucción firmada, T-added, monto actualizado |
| CA-10 | `tests/byte-incentives.e2e.ts` | `bounty limits and balance alert before signing` (`state.prepares===0`) |
| CA-10 | `tests/optimistic-incentive.test.ts` | `sheet filters quick amounts to the window` |
| CA-12 | `tests/byte-incentive-intents.test.ts` | `Phantom broadcast sends only the exact prepared bounty` (bytes alterados → 422; expirado → 409) |
| CA-12 | `tests/byte-phantom-client.test.ts` | `PhantomInstructionClient posts to the incentive path it was built with` |
| CA-13 | `tests/byte-incentive-instruction.test.ts` | `validateByteIncentive rejects other program, mint, escrow, source, amount or decimals` |
| CA-13 | `tests/byte-incentives.e2e.ts` | `tampered bounty transfer is never signed` |
| CA-14 | `tests/byte-incentive-intents.test.ts` | `prepare checks session, wallet, streamer, market, window, limits, escrow and Byte` (un subcaso por código de CA-14, y `plot_managed_intents` sin filas nuevas) |
| CA-15 | `tests/byte-incentive-intents.test.ts` | `same key same body returns the same intent; other body 409` y `resubmitting the same signature registers once` (`incentiveCalls===1`) y `a signature used by another intent is rejected` |
| CA-15 | `tests/byte-incentives.e2e.ts` | `double tap on Add bounty prepares and signs once` |
| CA-16 | `tests/byte-incentive-instruction.test.ts` | `verifyManagedIntent accepts the exact transferChecked top-level and inside Swig` y `rejects outside the 2 minute window or unsigned` |
| CA-16 | `tests/byte-incentive-intents.test.ts` | `submit with a transaction that differs registers nothing in Byte` |
| CA-17 | `tests/byte-incentive-intents.test.ts` | `registration: 2xx registered; timeout and 5xx pending then the worker retries with the same signature and key; 4xx rejected with an alert without key or body; 10 attempts rejected` (`registerPending`, reloj inyectado) y `a transfer submitted through recovery is registered by the worker` |
| CA-17 | `tests/byte-incentives.e2e.ts` | `registration pending and rejected copy` |
| CA-18 | `tests/byte-incentives.e2e.ts` | `closed market has no Add; closing while the sheet is open never signs; Byte down shows nothing charged` |
| CA-18 | `tests/byte-incentive-intents.test.ts` | `quote is open:false on a closed market or window and 503 when Byte is down` |
| CA-19, CA-20 | `tests/optimistic-incentive.test.ts` | `settled bounty: paid out by Byte, not paid and refunded, voided` y `resolution card shows the bounty apart from Your result for resolved and canceled` y `market card shows IncentiveResult when settled` |
| CA-19, CA-20, CA-21 | `tests/byte-incentives.e2e.ts` | `bounty result in My bets: paid, lost and voided (360/320)` (bloque `Bounty result` fuera de `Your result`, `fits()`) |
| CA-21 | `tests/byte-incentives.e2e.ts` | `fits()` en cada caso de arriba + `sheet confirm stays visible above the bottom edge` (bounding box del botón dentro del viewport tras enfocar el campo) |
| CA-22 | `tests/byte-docs.test.ts` | `deployment doc covers bounties: signer, USDC, escrow, partner route, PLOT_BYTE_INCENTIVES, alert` y `DESIGN §6 has no IncentiveGoal or (optimistic)` |
| CA-23 | `tests/byte-devnet-evidence.test.ts` | `incentive step records totals before and after, the transfer, the partner response without the key and the resubmission` (fakes; la key nunca aparece en el markdown) |

## Adenda (review 1)
- Migración aditiva `023-plot-byte-incentive-candidates.sql`: columna `plot_byte_incentives.candidate_signature`. Guarda la firma que el servidor conoce (broadcast de Phantom o submit antes de confirmar) para que el worker y `incentive.reconcile` la verifiquen on-chain con `managed.submit` y la registren; una tx que no coincide se descarta, una que falló on-chain o nunca llegó (intención vencida hace > 3 min) queda `failed`.
- El cliente reconcilia un aporte pendiente al cargar y cada 2 s (10 s después de 15 consultas) con `incentiveStatus()`.
- `addIncentive`: cualquier 2xx = registrado; 408/429 = ambiguo.
