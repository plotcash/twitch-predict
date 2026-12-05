---
task: issue-111-byte-incentives
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-111-conectar-la-ui-de-incentivos-con-los-inc-jnm5
sha: 6ae0590
status: resolved
---

# Design discussion · Incentivos de Byte en la UI (issue #111)

## Summary of change request

Conectar la UI de incentivos que ya existe (`IncentiveBar`, `IncentiveSheet`, `IncentiveResult`) con los incentivos reales de Byte en mercados Byte USDC. Quien mira un mercado ve el incentivo de cada opción en USDC y puede sumar uno. El aporte se registra en Byte a través de la capa de proveedores (la UI nunca habla con Byte). Al resolver, la tarjeta muestra a quién fue el incentivo y cuánto, separado del resultado personal; si el mercado se anula, muestra la devolución. Hace falta una capacidad de incentivos opcional en `MarketProvider`: Byte la implementa, PLOT no.

Restricciones de entorno para esta entrega:
- La sesión no tiene la key de partner de Byte ni secretos y no puede gastar fondos (`npm run test:live` prohibido). La evidencia devnet (CA 7) la corre un operador con un script, igual que en #110.
- Byte no tiene mercados abiertos para observar. Lo que se sabe sale del research §8 y del prototipo de esta etapa (bundle público y endpoints públicos, ver Decisiones).
- Todo merge a `main` puede desplegar. Hoy Byte no hace nada en producción mientras no cambie `PLOT_MARKET_PROVIDER` (`docs/deployment/byte-usdc.md`). Las migraciones tienen que funcionar con el código anterior.

## Current State

- En un mercado no aparece ningún incentivo, ni en PLOT ni en Byte. La tarjeta de mercado y la de resolución ya pueden mostrar un bloque "☀ {opción} bounty", pero ninguna pantalla les pasa datos, y el sheet "Add bounty" existe pero nadie lo abre.
- En la tarjeta, el bloque de incentivo se dibuja igual en un mercado abierto y en uno cerrado (con el texto "For @canal if X"). En la tarjeta de resolución se ve solo si el mercado está resuelto: en un mercado anulado no aparece nada. Además, la tarjeta de resolución solo la ve quien apostó.
- En la app de Byte, el usuario respalda una opción con una transferencia USDC desde su wallet al escrow de Byte, y después la app avisa a Byte. Si sale esa opción, el dinero va al "agente" del mercado. Si sale otra o se anula, vuelve a quien respaldó. Byte publica un mínimo, un máximo y un plazo por opción.
- Una apuesta Byte desde Plot la arma el servidor, la firma la wallet gestionada (Crossmint/Swig) o Phantom con wallet inyectada, y el servidor la verifica on-chain antes de darla por buena. Un doble toque o un reintento no generan una segunda apuesta.

## Desired End State

- En un mercado Byte USDC abierto, la tarjeta muestra el incentivo vigente de cada opción con monto, en USDC y con unidades explícitas, sin meta (Byte no tiene meta). Hay un botón Add de 44 px solo en la opción respaldable del mercado (Q3: la elige el streamer al crear el mercado; en los automáticos es la del logro positivo). El texto no depende solo del color y no promete a quién paga Byte (Q2): "Paid out by Byte if X wins · refunded otherwise".
- Add abre el sheet. El sheet trae de Byte, por el servidor, el mínimo, el máximo y el plazo, junto con el saldo USDC del usuario. Confirmar prepara una transferencia exacta que firma la wallet del usuario. El servidor la verifica on-chain y la registra en Byte. Un doble toque o un reintento no cobran dos veces.
- Si el plazo de Byte pasó, el mercado cerró o Byte no responde, no hay Add y el sheet no cobra nada. El usuario ve "Bounties are closed for this market" o "Byte is unavailable. Nothing was charged."
- Al resolver, la tarjeta de mercado (donde se lista un mercado resuelto, p. ej. el overlay del streamer) y la de resolución (My bets) muestran "☀ {opción} bounty · 135 USDC paid out by Byte" o "Not paid · {opción} lost · 135 USDC refunded to backers". En un mercado anulado muestran "135 USDC refunded to backers · market voided". Todo eso va en un bloque aparte del resultado personal de la apuesta.
- PLOT no muestra nada nuevo. Mientras el operador no habilite el aporte (`PLOT_BYTE_INCENTIVES=1`), el incentivo de Byte se ve pero no hay Add. Un mercado sin opción respaldable (mercados viejos, predicciones nativas de Twitch) muestra los montos que informe Byte, sin Add.

## What we're not doing

- Interpretar `cutoff`/`ratio` por nuestra cuenta: el plazo, el mínimo y el máximo salen del `incentive-quote` de Byte.
- Combinar apuesta e incentivo en una sola transacción (`sponsor-bet` con `incentive`).
- Recargar con Crossmint para un incentivo: si falta saldo, el sheet lo dice y no ofrece recarga.
- Historial personal de incentivos ("tu aporte de 10 USDC") y seguimiento on-chain de la devolución desde el escrow. La resolución muestra la regla y el resultado del incentivo, no si llegó la devolución a cada wallet.
- Reenviar el incentivo al streamer o prometer en la UI quién lo cobra (Q2: texto neutral; si la evidencia muestra que cobra Plot, el reenvío es otro issue).
- Elegir o cambiar la opción respaldable después de crear el mercado, o respaldar la otra opción desde Plot.
- Mostrar en el feed Active los mercados resueltos para quien solo aportó (sin apostar): ese historial personal queda afuera.
- Firmar transacciones de Phantom por deep link (sigue igual que en #110 Q4: en móvil se usa la wallet gestionada o el navegador interno de Phantom).
- Metas (`goal`), la vista `management` del streamer con datos reales y la extensión de navegador.
- Tocar la creación, la apuesta y la liquidación del adapter Byte (son de #110), salvo para agregar la capacidad.
- Cambiar variables de producción.

## Proposed End State Architecture

### Forma de los datos

Hay un solo dueño de cada dato:
- **Opción respaldable de un mercado:** Plot, columna nueva `plot_private.plot_twitch_markets.backed_outcome` (id de outcome o `NULL`). La escribe quien crea el mercado: el streamer desde el composer (`POST /api/plot/manage/create`) o el worker LoL según la métrica. `NULL` = sin Add (Q3).
- **Totales por opción:** Byte. Se leen en la misma llamada `GET /api/partner/markets/{pm}` que ya hace `marketView`, con caché de 3 s, sin una llamada nueva.
- **Ventana, mínimo y máximo de un aporte:** Byte (`incentive-quote`), consultado por el servidor.
- **Aporte en curso:** `plot_managed_intents` (operación `add_incentive`, programa Tokenkeg), como cualquier intención firmada.
- **Estado del registro en Byte de un aporte ya transferido:** tabla nueva `plot_byte_incentives` en la base del sponsor, clave = intención.

```ts
// src/markets/provider.ts  (amounts: decimal strings in base units, USDC 6 decimals)
export type MarketIncentive={outcomeId:string;amount:string;backers:number|null;goal?:string};
export type IncentiveQuote={outcomeId:string;open:boolean;minUnits:string;maxUnits:string;deadline:string};
export type IncentiveAction='incentive.prepare'|'incentive.get'|'incentive.submit'|'incentive.reconcile'|'incentive.broadcast';
export interface IncentiveCapability {
  /** Byte's window and limits for one option; open:false when the market, the option or the window is closed. */
  quote(actor:MarketActor,market:MarketReference,outcomeId:string):Promise<IncentiveQuote>;
  /** Prepare, sign, submit and read a bounty transfer, with the same session, wallet and Idempotency-Key as a bet. */
  invoke(action:IncentiveAction,actor:MarketActor,input:ProviderInput):Promise<unknown>;
  /** Worker: registers transferred bounties Byte has not confirmed yet. */
  registerPending(canRun:()=>Promise<boolean>):Promise<void>;
}
export type MarketView={/* … */ incentives?:MarketIncentive[]};   // absent = unknown, never shown as 0
export interface MarketProvider { /* … */ incentives?:IncentiveCapability }  // absent = no Add (PLOT, or flag off)
```

Lo que llega a la UI:

```ts
// src/plot/plot-read-client.ts
export type PlotIncentives={canAdd:boolean;backedOutcomeId:string|null;options:MarketIncentive[]};
export type PlotReadMarket={/* … */ incentives?:PlotIncentives|null};
```

`canAdd` = el proveedor tiene `incentives` (o sea, el operador puso `PLOT_BYTE_INCENTIVES=1`) **y** `backedOutcomeId` no es `NULL`. No incluye la ventana: esa se valida al abrir el sheet y al preparar. Las tarjetas leen `market.incentives` directamente; la pantalla solo les pasa `onAddIncentive(outcomeId)`.

Rutas (todas bajo `/api/plot/v1`, tras sesión; las de escritura además con wallet propia y sin cuentas de streamer):

```text
GET  /markets/:broadcaster/:prediction/incentive-quote?option=<outcomeId>   → IncentiveQuote
POST /providers/:providerId/incentive-intents          (Idempotency-Key)
     body {wallet, operation:'add_incentive', parameters:{marketIdentity, option, amount}}
     → {id, instruction, expiresAt, status}
GET  /providers/:providerId/incentive-intents/:id                → {id, status, signature, expiresAt, registration}
POST /providers/:providerId/incentive-intents/:id/submit         {signature} → {signature, status, registration}
POST /providers/:providerId/incentive-intents/:id/reconcile      → {id, status, signature, expiresAt, registration}
POST /providers/:providerId/incentive-intents/:id/broadcast      {transaction}   (Phantom)
```

El router resuelve el proveedor (`providers.forMarket` en el quote, `:providerId` en las intenciones) y llama a `provider.incentives.quote|invoke`. Si el proveedor no tiene `incentives`, responde 404 `incentives_unavailable`. `ProviderAction` y el `invoke` de apuestas de Byte no cambian.

### Dos formas consideradas

| | A · Lectura dentro de `MarketView` + capacidad opcional `incentives?` (elegida) | B · Endpoint y estado propios del incentivo |
|---|---|---|
| Lectura | `marketView` devuelve `incentives`; `read.ts` la pasa al feed que la UI ya consulta cada 10 s, junto con `backed_outcome` | `incentives?(market):Promise<MarketIncentive[]>` + `GET /markets/:id/incentives`; la UI consulta por separado |
| Dueño del estado en la UI | Uno: el feed de mercados | Dos: el feed y otra consulta por mercado, que pueden quedar desfasados (mercado cerrado con Add visible) |
| Lo que sabe quien llama | La tarjeta lee `market.incentives`; Add depende de `canAdd` | La pantalla tiene que saber el proveedor, la ruta y cuándo volver a consultar |
| Llamadas a Byte | 0 nuevas por lectura (mismo GET partner) | 1 más por mercado y por consulta |
| Aporte | Mismas intenciones gestionadas (`ManagedIntents`, `ManagedIntentClient`), otra ruta y otra operación | Protocolo nuevo de preparar, firmar y confirmar |

Se elige A porque deja un solo dueño por estado y quien llama sabe menos. B duplica la consulta y la máquina de estados del cliente sin ganar nada. Dentro de A, la capacidad es un objeto opcional (`incentives?`) con su propio `invoke`, como `fundingTarget?` es un método opcional, y no una cadena más en `ProviderAction` que PLOT tendría que rechazar y que obligaría a tocar el `invoke` de apuestas de Byte (de #110).

Para la opción respaldable también hubo dos formas: (1) columna `backed_outcome` escrita al crear, o (2) derivarla al leer (en LoL desde `lol_market_resolution.metric`, en el resto desde otra tabla). Se elige (1): un solo dueño y un solo lugar donde leerla, y el builder del aporte la valida con la misma consulta que ya hace para ver si el mercado está abierto.

### Flujo

```text
Crear mercado: composer (Bounty option) ─► POST /api/plot/manage/create {…, backedOption:0|1} ─► registerMarket ─► backed_outcome='0'|'1'
               LoL worker ─► rankedTemplates: win→'0' (Win), kills→'0' (Over), assists→'0' (Over), deaths→'1' (Under)
               Twitch nativo / POST /markets / mercados viejos ─► backed_outcome NULL

Byte GET /api/partner/markets/{pm}  ──(caché 3 s)──► byte.marketView
   incentiveTotals:number[] (unidades base)            └─ incentives: [{outcomeId, amount, backers|null}]  (Plot outcomes por índice)
read.ts (+ backed_outcome) ──► PlotReadMarket.incentives {canAdd, backedOutcomeId, options} ──► PlotMarketCard / PlotResolutionCard
   abierto → IncentiveBar por opción con monto > 0, y la respaldable si canAdd (+ Add si canAdd && ready && enabled)
   resuelto/anulado → IncentiveResult por opción con monto > 0
Add ─► IncentiveSheet ─► GET incentive-quote ─► byte.incentives.quote ─► Byte GET /api/predictions/{pm}/incentive-quote?option=i&bet=0
Confirm ─► ManagedIntentClient(path=incentive-intents, scope propio) | PhantomInstructionClient(path=incentive-intents)
   prepare ─► byte.incentives.invoke('incentive.prepare') ─► ManagedIntents(Tokenkeg, lifetime 2 min).prepare ─► buildByteIncentive:
       mercado vinculado y abierto (como bet-builder) + option == backed_outcome + quote.open + deadline > now+2 min+15 s
       + min ≤ units ≤ (max ?? room) + escrow de config == BYTE_ESCROW + ATA USDC del escrow existe
       → transferChecked(source=ATA(wallet), mint, dest=ATA(BYTE_ESCROW), owner=wallet, units, 6)
   firma: Crossmint executeInstructions | Phantom broadcast
   submit ─► managed.submit (verifyManagedIntent) ─► INSERT plot_byte_incentives('pending') ON CONFLICT DO NOTHING
          ─► Byte POST /api/partner/markets/{pm}/incentives {option, tx:<firma>} (Bearer, idempotency-key=intent id)
               2xx → 'registered'   ambiguo → 'pending' (worker reintenta, máx. 10)   4xx o 10 intentos → 'rejected' + alerta
   get ─► {registration} para que la tarjeta muestre "Bounty added" / "Registering with Byte…" / rechazo (Q1)
```

### Qué se puede verificar hoy y qué no

| Pieza | Cómo se prueba sin key |
|---|---|
| Mapeo de `incentiveTotals` y `incentives` → `MarketIncentive[]`. Si falta, el campo queda ausente; un índice fuera de rango hace fallar el mapeo cerrado | unit (`byteFixture` con incentivos) |
| `quote`: unidades base, `open:false`, plazo vencido, Byte caído | unit con transporte falso |
| `incentive.prepare`: sesión, wallet propia, streamer, mercado cerrado, ventana, límites, escrow distinto, idempotencia y conflicto de hash | unit + Postgres (`cloudApp` real, patrón `byte-bet-intents.test.ts`) |
| Verificación on-chain del `transferChecked`: mint, cuentas, importe, decimales, Swig por CPI | unit con transacciones simuladas (patrón #110) |
| Registro en Byte: 2xx, timeout, 5xx, 4xx, reintento del worker con la misma firma | unit + Postgres |
| UI: ver el incentivo, agregarlo, doble toque, mercado cerrado y resultado (ganó, perdió, anulado) a 360 y 320 px | E2E con el arnés de `byte-usdc-bet.e2e.ts` |

| Depende de Byte (evidencia del operador) | Comportamiento seguro mientras tanto |
|---|---|
| Que la ruta partner sea `/incentives` y acepte `{option, tx}` | El aporte está apagado por defecto. Si Byte responde 404 o 400, el aporte queda `rejected` y no se reintenta solo (Q1) |
| Que el GET partner traiga `incentiveTotals` | Si no viene, no se muestra el bloque (no se muestra 0) |
| Que `incentive-quote` responda para mercados partner | Si falla, no hay Add y se muestra "Bounties are closed / unavailable" |
| Que Byte acepte un aporte firmado por una wallet Swig (transferencia por CPI) | Si no lo acepta, el operador no habilita el aporte para gestionadas y se documenta, como en #110 |
| Quién cobra en un mercado partner | Texto neutral (Q2): "Paid out by Byte", sin @canal |
| Que `incentive-quote` responda sin autenticación para mercados partner | Si pide sesión o key, falla cerrado: sin Add y "Bounties are closed for this market" |

Evidencia a cargo del operador: se suma un paso al script de #110. Hace un aporte desde una wallet gestionada y otro desde Phantom en un mercado USDC de devnet, y registra la firma, la respuesta de la ruta partner (sin la key), `incentiveTotals` antes y después, el reintento con la misma firma (que no tiene que duplicar) y, al resolver o anular, el destino de los fondos. Resultado en `08-evidencia-devnet.md`.

## Decisiones tomadas

| Decisión | Motivo / evidencia |
|---|---|
| El incentivo es en USDC y se paga con un único `transferChecked` del usuario al ATA USDC del escrow. Prepare exige que ese ATA exista, así la transacción tiene una sola instrucción, como pide `ManagedIntents`. | Research §8: la web de Byte usa `G5` con el mint de la moneda del mercado. El escrow ya tiene ATA USDC porque Byte lo usa. |
| La dirección del escrow (`BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ`), el mint `4zMMC9…`, `Tokenkeg…` y los 6 decimales quedan fijos en código. Si `/api/bets/open` dice otro escrow, el aporte se pausa. | Mismo criterio que #110: un endpoint público alterado no puede redirigir fondos. Prototipo: `sol.escrow` = `sol.authority` = `BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ` (observado otra vez en etapa specs, 2026-12-05). |
| El servidor registra el aporte en Byte con la key de partner. El usuario firma desde su wallet y la UI no habla con Byte. | La ruta de usuario pide la cookie de Byte (`credentials:"same-origin"`, research §8), que un usuario de Plot no tiene. El ticket pide pasar por la capa de proveedores. |
| Payload partner: `POST /api/partner/markets/{pm}/incentives {option, tx}`, en plural, con `idempotency-key` = id de la intención. | Copia la ruta de usuario observada. Las dos variantes devuelven 401 antes de ver si existen. Lo confirma la evidencia. |
| No se interpretan `cutoff` y `ratio`: plazo, mínimo y máximo salen de `incentive-quote`. Si el quote falla, no hay aporte. | Prototipo sobre el bundle actual (`/predict`, chunks `2391-*` y `page-*`): ningún código cliente lee `cutoff` ni `ratio`. La web solo usa `incentive-quote` (`min`, `room`, `max`, `deadline`, `open`) y lo vuelve a pedir cada 4 s. Fallar cerrado sigue el patrón de `config()`. |
| `incentiveTotals`, `min`, `room` y `max` están en **unidades base** (USDC × 10⁶) y `deadline` en ms. | Prototipo: la web formatea los totales con `k3(v,'usdc')=v/1e6`, y el quote lo divide por `JX('usdc')=1e6`. Esto corrige el research §8, que suponía unidades humanas. |
| El tope del aporte es `max` si viene y, si no, `room`. Mínimo = `min`. No hay otro tope de Plot. | Es la regla visible de Byte ("at least what is bet against this side", "the average volume per side"). |
| La razón que manda Byte (`reason`) no se muestra: la UI usa textos fijos. | `BytePartnerClient` nunca reenvía cuerpos de Byte. |
| Los totales se leen del mismo `GET /api/partner/markets/{pm}` (campos opcionales en el esquema). Si faltan, `incentives` queda ausente, no en 0. | Prototipo: el objeto público de mercado (`/api/sessions/{id}/predictions`) trae `incentives` e `incentiveTotals` junto a los mismos campos que el esquema partner, también en mercados resueltos o anulados. Así la resolución tiene datos sin depender de `/api/bets/open`, que solo lista mercados abiertos. |
| `backers` = cantidad de entradas de `incentives` con esa opción si la forma se puede leer; si no, `null` y no se muestra la fila "Backers". | La forma de `incentives` no se observó (todas las listas estaban vacías). Mostrar un 0 inventado sería falso. |
| No se manda `goal`: sin barra, solo el monto. | Byte no tiene meta. DESIGN §6: "Sin meta: sin barra; solo el monto". |
| La intención del aporte va en `plot_managed_intents` con `program_id=Tokenkeg…` y `operation='add_incentive'`, con otra instancia de `ManagedIntents`, sin `fundRent`. | Idempotencia `(user_id, idempotency_key)`, `request_hash` y firma única ya resueltas. Las consultas de apuestas Byte filtran por `program_id` del programa Byte y no ven estas filas. |
| Tabla nueva `plot_byte_incentives(intent_id PK, broadcaster, prediction, pm, option, units, wallet, signature UNIQUE, status pending/registered/rejected, attempts, last_error, created_at, registered_at)`. Se crea con `CREATE TABLE IF NOT EXISTS`, junto a 007 y 012, en la base del sponsor. | Es aditiva: el código anterior no la lee, así que un rollback no rompe nada. Hace falta para reintentar el registro sin depender del cliente. |
| La intención del aporte vive 2 min (instancia propia de `ManagedIntents` con `lifetimeMs=120_000`). Prepare exige `deadline > ahora + 2 min + 15 s`; si no, "Bounties are closed for this market". La verificación on-chain rechaza transacciones fuera de la vida de la intención. | Una transferencia que llega después del plazo de Byte no se registraría y dejaría fondos en el escrow. `ManagedIntents` tiene una vida fija por instancia; acortarla evita tocar su código y cierra el aporte como mucho 2 min y 15 s antes del plazo. Margen de 15 s de `bet-builder`. |
| Un mercado se puede respaldar con la misma regla que se usa para apostar (`phase='open'`, `closes_at > now()+15s`, Byte `open`), más `quote.open`. | Ya existe en `bet-builder` y da el mismo error 409 `market_closed`. |
| Un mercado sin opción respaldable (`backed_outcome IS NULL`) muestra los montos que informe Byte, sin Add; prepare responde 422 `not_backable`. | Mercados creados antes de la migración, predicciones nativas de Twitch (`POST /markets`, Helix) y LoL sin métrica no tienen una opción elegida. Inventar una (p. ej. la primera) contradice Q3. |
| La migración llena `backed_outcome` en los mercados LoL abiertos que ya existen, desde `lol_market_resolution.metric` (deaths → `'1'`, el resto → `'0'`). Los mercados viejos de streamer quedan en `NULL`. | La métrica identifica sin ambigüedad el logro positivo (Q3) y el UPDATE solo toca filas sin valor. No hay forma de saber qué habría elegido un streamer. |
| Las cuentas de streamer no pueden aportar. | Mismo chequeo que `invoke` para apuestas. DESIGN §6: la vista del streamer no tiene Add. Evita que el streamer se pague a sí mismo. |
| Verificación de la transacción = `verifyManagedIntent` (una instrucción Tokenkeg con data `[12, units u64 LE, 6]` y cuentas exactas, Swig por CPI incluido). Del lado del cliente, un `validate` propio vuelve a comprobar programa, cuentas, importe y escrow antes de firmar. | El ticket pide validar como una apuesta. Usa el patrón de `validateManagedInstruction` y `verifyFinalizedUsdcPayment`. |
| Registro: se hace en el mismo `submit`. Un error ambiguo (timeout o 5xx) deja `pending` y lo reintenta un barrido del worker con la misma firma, cada vez más espaciado, hasta 10 intentos. Un 4xx deja `rejected`. | Sigue el patrón de `ByteError` (ambiguous o rejected). Reenviar la misma firma no puede contar dos veces el aporte, porque Byte identifica el aporte por la firma (si no, cualquiera podría repetirla). Lo confirma la evidencia. |
| El aporte se habilita con `PLOT_BYTE_INCENTIVES=1` (por defecto apagado). Sin eso, `byte.incentives` no existe y `canAdd=false`, pero la lectura se muestra igual. | Precedente: #110 Q1 (implementar entero y habilitar por variable después de la evidencia) y `byte-usdc.md`. Permite habilitar apuestas Byte sin el aporte si su evidencia falla. |
| Si falta saldo, el sheet muestra "You don't have enough USDC" (ya lo hace) y no ofrece recarga. | Es lo más chico. La recarga por intención está atada a apuestas (`fundingTarget`). |
| Wallet: se usa la gestionada en móvil y Phantom solo con wallet inyectada, como la apuesta Byte. | Precedente #110 Q4. AGENTS: en móvil no se asume wallet inyectada. |
| La tarjeta de mercado muestra `IncentiveBar` mientras está abierta o cerrada sin resolver, e `IncentiveResult` cuando está resuelta o anulada. La de resolución muestra `IncentiveResult` resuelta **o anulada**. `IncentiveResult` agrega el caso anulado ("N USDC refunded to backers · market voided") y, si perdió, "Not paid · X lost · N USDC refunded to backers". | El ticket pide que la tarjeta muestre el resultado. El feed Active de `/app` solo lista mercados abiertos o cerrados (`plot-market-panel.tsx`, filtro `open|locked`), así que en `/app` el resultado se ve en My bets; la tarjeta de mercado lo muestra donde se listan mercados resueltos (overlay `streamer-app.tsx`). Texto de Byte: "Refunded if another side wins or the prediction is voided". |
| El bloque de incentivo va siempre aparte del resultado personal. Los textos llevan icono y palabra (☀, ✓, "Not paid", "Refunded"), no solo color. Los montos van en `X USDC` con Space Grotesk tabular. | AGENTS.md y DESIGN §5 y §7. |
| Sheet a 360 y 320 px: un botón principal abajo, con el área segura de abajo respetada. El campo de monto queda visible con el teclado abierto. Las opciones rápidas se filtran por `[min, max]`. | AGENTS.md (mobile-first, teclado, 44 px). El patrón `AmountField`/`BetSheet` ya limita `quick`. |
| UI en inglés. Textos nuevos: "Bounties are closed for this market.", "Byte is unavailable. Nothing was charged.", "Registering your bounty with Byte…", "Bounty added: N USDC on X.", "Paid out by Byte if X wins · refunded otherwise", "Bounty option". Lista completa en `04-spec-funcional.md`. | DESIGN §9. |
| Tests: `byteFixture` gana `incentiveTotals`, `incentives`, `escrow`, `incentive-quote` y la ruta partner de incentivos. E2E en el arnés de `byte-usdc-bet.e2e.ts`, con `sizes` 360×800 y 320×740 y `reducedMotion`. | Patrones existentes (research §7). |
| `DESIGN.md` §6: se borran `IncentiveGoal` y "(optimistic)", que no existen, y se describe el bloque real. | Mantener la guía fiel al código. |

## Design Questions

Ninguna abierta. Las tres se resolvieron con el dueño el 2026-12-05 (ver abajo).

## Resolved Design Questions

### Q1 · Por dónde pasa el dinero del aporte → **A. Directo al escrow de Byte**

**Elegida: A** - El usuario transfiere USDC desde su wallet al ATA USDC del escrow de Byte, como en la app de Byte, y el servidor registra el aporte con la key de partner. Plot no custodia fondos ni suma una wallet caliente. Ante un rechazo firme de Byte (4xx, o 10 intentos ambiguos agotados), el aporte queda `rejected`, el usuario ve "Byte did not record this bounty. We're getting your N USDC back; no action needed.", el operador recibe una alerta (log JSON `byte_incentive_rejected` y analytics `incentive_rejected`, sin key ni cuerpo de Byte) y gestiona la devolución manual con Byte. El aporte nace apagado: `byte.incentives` solo existe con `PLOT_BYTE_INCENTIVES=1`, que el operador activa después de revisar la evidencia devnet.

```ts
// byte-provider.ts: the capability exists only when the operator enables it
incentives: d.env.PLOT_BYTE_INCENTIVES==='1' ? byteIncentives({database,sponsorPool,partner,connection,lifecycle,accounts,alert,analytics,now}) : undefined,
// incentives.ts, after managed.submit verified the transfer
try{await partner.addIncentive(pm,{option,tx:signature},{idempotencyKey:intentId});status='registered';}
catch(e){status=e instanceof ByteError&&e.kind==='rejected'?'rejected':'pending';}
if(status==='rejected')alert('incentive_rejected',{broadcaster,prediction,detail:pm});
```

Descartadas: **B** (pagar a una wallet de Plot que reenvía al escrow) automatiza la devolución pero convierte a Plot en custodio con una wallet caliente que firma el servidor. **C** (A + devolución desde la tesorería de Plot) protege al usuario a costa de la tesorería y de una conciliación con Byte.

### Q2 · A quién promete la UI que va el incentivo → **A. Texto neutral**

**Elegida: A** - La UI no nombra al canal como destinatario. Abierto: "Paid out by Byte if X wins · refunded otherwise" ("Be the first · " delante si el total es 0). Sheet: "If X wins · Byte pays out N USDC" y "Otherwise · refunded to your wallet". Resuelto: "N USDC paid out by Byte". Perdido: "Not paid · X lost · N USDC refunded to backers". Anulado: "N USDC refunded to backers · market voided". El nombre del pagador sale de `market.venue.by` ("Byte"). Cuando la evidencia confirme el destinatario se ajusta el texto (y, si cobra Plot, se abre otro issue para reenviar al streamer).

```tsx
// optimistic-incentive.tsx: the payer replaces the channel prop
<IncentiveBar incentive={i} outcomeTitle={label} paidBy={market.venue?.by??'Byte'} onAdd={…}/>
const note=`${amount===0n?'Be the first · ':''}Paid out by ${paidBy} if ${outcomeTitle} wins · refunded otherwise`;
```

Descartadas: **B** (mantener "@canal" y comprometer el reenvío) obliga a Plot a custodiar y pagar a streamers. **C** (solo lectura hasta confirmar) deja sin probar el flujo de aporte.

### Q3 · Qué opción se puede respaldar → **Other: la elige el streamer; en los automáticos, la del logro positivo**

Respuesta textual del dueño: "La elige el streamer o para mercados que se crean automaticamente es la opción que no controla el streamer directamente (ganar partida, menos muertes que x, mas kills que x)".

Interpretación registrada: la opción respaldable es la "optimista". En los mercados que crea el streamer, la elige él al crearlo. En los mercados automáticos (LoL), es la opción del logro positivo del streamer (ganar la partida, menos muertes que X, más kills o asistencias que X), no la que podría provocar a propósito (perder, morir más).

**Elegida** - Columna `plot_private.plot_twitch_markets.backed_outcome text NULL` (migración aditiva con `CHECK (backed_outcome IS NULL OR outcomes ? backed_outcome)`; el código anterior no la nombra en su `INSERT`, así que escribe `NULL`). La escribe `TwitchProjection.register` con el valor que le pasan:
- Streamer: `MarketComposer` suma el grupo "Bounty option" (dos radios de 44 px con el texto de cada opción, la 1 preseleccionada; ayuda "Viewers can add a USDC bounty to this option. Pick the outcome you're playing for."). `createMarketInput` acepta `backedOption: 0|1` opcional; `registerMarket` lo traduce a `backed_outcome=String(backedOption)`.
- LoL: `rankedTemplates` agrega `backedOption` por plantilla: win → 0 (`Win`), kills → 0 (`Over`), assists → 0 (`Over`), deaths → 1 (`Under`).
- Twitch nativo (`POST /api/plot/v1/markets`, Helix), operador sin plantilla y mercados viejos: `NULL`. La migración llena los LoL abiertos desde `lol_market_resolution.metric`.
- `NULL` = sin Add: la tarjeta muestra los montos que informe Byte sin botón, y prepare responde 422 `not_backable`. Un aporte en otra opción que la respaldable responde lo mismo.

```ts
// create-market.ts
export const createMarketInput=z.object({…,backedOption:z.union([z.literal(0),z.literal(1)]).optional()}).strict();
await projection.register(owner,{…,backedOutcome:input.backedOption===undefined?null:String(input.backedOption)});
// lol-creation.ts
const BACKED={win:0,kills:0,assists:0,deaths:1} as const;   // the streamer's positive achievement
// read.ts
incentives: chain?.incentives ? {canAdd:!!provider?.incentives&&row.backed_outcome!==null,backedOutcomeId:row.backed_outcome??null,options:chain.incentives} : null
```

Descartadas: **A** (siempre la primera opción) no respeta la elección del streamer ni el caso "Under X deaths", donde la opción positiva es la segunda. **B** (las dos opciones) suma una segunda acción por tarjeta y altura a 320 px, y permite respaldar la opción que el streamer puede provocar.

## Patterns to follow

Capacidad opcional que el consumidor chequea (`src/markets/funding.ts:20`):
```ts
if(!provider.fundingTarget||!funding?.topUpUsdc||provider.config.network!=='devnet')throw new ProviderError('USDC funding unavailable',422);
```
Propuesto en el router:
```ts
const target=providers.get(providerId.parse(req.params.providerId));
if(!target.incentives)throw new ProviderError('Bounties are not available for this market.',404,'incentives_unavailable');
res.json(await target.incentives.invoke('incentive.prepare',user,{key:req.get('Idempotency-Key'),body:req.body??{}}));
```

Verificar un `transferChecked` exacto (`src/cloud/plot/usdc-payment.ts:25`):
```ts
if(parsed.type!=='transferChecked'||parsed.info?.mint!==terms.mint||parsed.info?.authority!==terms.wallet||parsed.info?.source!==source||parsed.info?.destination!==destination||parsed.info?.tokenAmount?.amount!==terms.units)throw new Error('Payment terms mismatch');
```
Propuesto en el builder del aporte (lo vuelve a comprobar `verifyManagedIntent`):
```ts
const ix=createTransferCheckedInstruction(ata(wallet,BYTE_USDC_MINT),new PublicKey(BYTE_USDC_MINT),ata(BYTE_ESCROW,BYTE_USDC_MINT),new PublicKey(wallet),units,BYTE_USDC_DECIMALS);
return {transaction:new Transaction().add(ix),newAccounts:0,rentLamports:0};
```

Lectura con campos opcionales y falla cerrada (`src/markets/byte/partner-client.ts:32-38`). Propuesto:
```ts
incentiveTotals:z.array(amount).optional(),incentives:z.array(z.unknown()).optional(),
// .refine: incentiveTotals ausente o de largo == options.length
```

Cliente de intenciones reutilizado con otra ruta (`src/plot/managed-wallet.ts:126`, `src/plot/client-controller.ts:54`):
```ts
new ManagedIntentClient(store,transport,`${scope}.${BYTE_PROVIDER_ID}.incentive`,wallet,byteClient,validateByteIncentive,BYTE_INCENTIVES_PATH);
```

Tarjeta: incentivo según estado (`src/ui/components/plot-market-card.tsx:62`). Propuesto:
```tsx
{shownIncentives(market).map(({incentive,label,backed})=>settled
  ?<IncentiveResult key={incentive.outcomeId} incentive={incentive} outcomeTitle={label} winnerId={market.winnerId} canceled={market.chainStatus==='canceled'} paidBy={paidBy}/>
  :<IncentiveBar key={incentive.outcomeId} incentive={incentive} outcomeTitle={label} paidBy={paidBy} onAdd={backed&&ready&&enabled&&market.incentives?.canAdd&&onAddIncentive?()=>onAddIncentive(incentive.outcomeId):undefined}/>)}
```
