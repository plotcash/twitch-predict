---
task: issue-111-byte-incentives
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-111-conectar-la-ui-de-incentivos-con-los-inc-jnm5
sha: 6ae0590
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

- En un mercado Byte USDC abierto, la tarjeta muestra el incentivo vigente de cada opción respaldada, en USDC y con unidades explícitas, sin meta (Byte no tiene meta). Hay un botón Add de 44 px para la opción que se puede respaldar (Q3). El texto no depende solo del color.
- Add abre el sheet. El sheet trae de Byte, por el servidor, el mínimo, el máximo y el plazo, junto con el saldo USDC del usuario. Confirmar prepara una transferencia exacta que firma la wallet del usuario. El servidor la verifica on-chain y la registra en Byte. Un doble toque o un reintento no cobran dos veces.
- Si el plazo de Byte pasó, el mercado cerró o Byte no responde, no hay Add y el sheet no cobra nada. El usuario ve "Bounties are closed for this market" o "Byte is unavailable. Nothing was charged."
- Al resolver, la tarjeta de mercado (no solo la de resolución) muestra "☀ {opción} bounty · 135 USDC → {destinatario}" o "Not paid · {opción} lost · refunded to backers". En un mercado anulado muestra "Bounty refunded to backers · market voided". Todo eso va en un bloque aparte del resultado personal de la apuesta.
- PLOT no muestra nada nuevo. Mientras el operador no habilite el aporte, el incentivo de Byte se ve pero no hay Add.

## What we're not doing

- Interpretar `cutoff`/`ratio` por nuestra cuenta: el plazo, el mínimo y el máximo salen del `incentive-quote` de Byte.
- Combinar apuesta e incentivo en una sola transacción (`sponsor-bet` con `incentive`).
- Recargar con Crossmint para un incentivo: si falta saldo, el sheet lo dice y no ofrece recarga.
- Historial personal de incentivos ("tu aporte de 10 USDC") y seguimiento on-chain de la devolución desde el escrow. La resolución muestra la regla y el resultado del incentivo, no si llegó la devolución a cada wallet.
- Reenviar el incentivo al streamer (depende de Q2; en ese caso sería otro issue).
- Firmar transacciones de Phantom por deep link (sigue igual que en #110 Q4: en móvil se usa la wallet gestionada o el navegador interno de Phantom).
- Metas (`goal`), la vista `management` del streamer con datos reales y la extensión de navegador.
- Tocar la creación, la apuesta y la liquidación del adapter Byte (son de #110), salvo para agregar la capacidad.
- Cambiar variables de producción.

## Proposed End State Architecture

### Forma de los datos

Hay un solo dueño de cada dato:
- **Totales por opción:** Byte. Se leen en la misma llamada `GET /api/partner/markets/{pm}` que ya hace `marketView`, con caché de 3 s, sin una llamada nueva.
- **Ventana, mínimo y máximo de un aporte:** Byte (`incentive-quote`), consultado por el servidor.
- **Aporte en curso:** `plot_managed_intents`, como cualquier intención firmada.
- **Estado del registro en Byte de un aporte ya transferido:** tabla nueva `plot_byte_incentives`, clave = intención.

```ts
// src/markets/provider.ts  (amounts: decimal strings in base units, USDC 6 decimals)
export type MarketIncentive={outcomeId:string;amount:string;backers:number|null;goal?:string};
export type IncentiveQuote={outcomeId:string;open:boolean;minUnits:string;maxUnits:string;deadline:string};
export type IncentiveStatus='prepared'|'submitted'|'registered'|'unregistered'|'expired'|'failed';
export interface IncentiveCapability {
  /** Byte's window and limits for one option; open:false when the market or the window closed. */
  quote(actor:MarketActor,market:MarketReference,outcomeId:string):Promise<IncentiveQuote>;
}
export type MarketView={/* … */ incentives?:MarketIncentive[]};   // absent = unknown, never shown as 0
export interface MarketProvider { /* … */ incentives?:IncentiveCapability }  // absent = no Add
```

Lo que llega a la UI:

```ts
// src/plot/plot-read-client.ts
export type PlotReadMarket={/* … */ incentives?:{canAdd:boolean;options:MarketIncentive[]}|null};
```

`canAdd` = el proveedor tiene `incentives` **y** el aporte está habilitado por el operador. No incluye la ventana: esa se valida al abrir el sheet y al preparar.

El aporte reutiliza el protocolo de intenciones gestionadas que ya usan las apuestas Byte (`ManagedIntentClient` con otro `path`, `PhantomInstructionClient` para wallet inyectada):

```text
POST /api/plot/v1/providers/:providerId/incentive-intents          (Idempotency-Key)
     body {wallet, operation:'add_incentive', parameters:{broadcaster,prediction,outcomeId,units}}
     → {id, instruction, expiresAt, status}
POST /api/plot/v1/providers/:providerId/incentive-intents/:id/submit     {signature}
POST /api/plot/v1/providers/:providerId/incentive-intents/:id/broadcast  {transaction}   (Phantom)
GET  /api/plot/v1/providers/:providerId/incentive-intents/:id            → {status}
GET  /api/plot/v1/providers/:providerId/incentive-quote?broadcaster=&prediction=&option=
```

El router despacha a `provider.invoke('incentive.prepare'|'incentive.submit'|'incentive.broadcast'|'incentive.get')`, tras el mismo chequeo de sesión, wallet y streamer que `invoke`. Si el proveedor no tiene `incentives`, devuelve 404 `incentives_unavailable`.

### Dos formas consideradas

| | A · Lectura dentro de `MarketView` + capacidad opcional `incentives?` (elegida) | B · Endpoint y estado propios del incentivo |
|---|---|---|
| Lectura | `marketView` devuelve `incentives`; `read.ts` la pasa al feed que la UI ya consulta cada 10 s | `incentives?(market):Promise<MarketIncentive[]>` + `GET /markets/:id/incentives`; la UI consulta por separado |
| Dueño del estado en la UI | Uno: el feed de mercados | Dos: el feed y otra consulta por mercado, que pueden quedar desfasados (mercado cerrado con Add visible) |
| Lo que sabe quien llama | La tarjeta recibe `market.incentives`; Add depende de `canAdd` | La pantalla tiene que saber el proveedor, la ruta y cuándo volver a consultar |
| Llamadas a Byte | 0 nuevas por lectura (mismo GET partner) | 1 más por mercado y por consulta |
| Aporte | Mismas intenciones gestionadas, otra ruta y otra operación | Protocolo nuevo de preparar, firmar y confirmar |

Se elige A porque deja un solo dueño por estado y quien llama sabe menos. B duplica la consulta y la máquina de estados del cliente sin ganar nada. Dentro de A, la capacidad es un objeto opcional (`incentives?`), como `fundingTarget?`, y no una cadena más en `ProviderAction` que cada proveedor tendría que rechazar. Las operaciones de escritura pasan por `invoke` porque reutilizan su autenticación, `Idempotency-Key` y el manejo de errores.

### Flujo

```text
Byte GET /api/partner/markets/{pm}  ──(caché 3 s)──► byte.marketView
   incentiveTotals:number[] (unidades base)            └─ incentives: [{outcomeId, amount, backers|null}]  (Plot outcomes por índice)
read.ts ──► PlotReadMarket.incentives {canAdd, options} ──► plot-market-panel ──► PlotMarketCard
   abierto → IncentiveBar (+ Add si canAdd && ready && enabled)   resuelto/anulado → IncentiveResult
Add ─► IncentiveSheet ─► GET incentive-quote ─► byte.incentives.quote ─► Byte GET /api/predictions/{pm}/incentive-quote?option=i
Confirm ─► ManagedIntentClient(path=incentive-intents)
   prepare ─► byte.invoke('incentive.prepare'):
       mercado vinculado y abierto (como bet-builder) + quote.open + min ≤ units ≤ max + escrow de config == fijado
       ManagedIntents(program=Tokenkeg).prepare → transferChecked(source=ATA(wallet,USDC), mint, dest=ATA(ESCROW,USDC), owner=wallet, units, 6)
       expiresAt = min(now+5 min, quote.deadline − 15 s)
   firma: Crossmint executeInstructions | Phantom broadcast
   submit ─► verifyManagedIntent ─► INSERT plot_byte_incentives(status 'pending')
          ─► Byte POST /api/partner/markets/{pm}/incentives {option, tx:<firma>} (Bearer, idempotency-key=intent id)
               2xx → 'registered'   ambiguo → sigue 'pending' (el worker reintenta con la misma firma)   4xx → 'rejected' (Q1)
   get ─► {status} para que el sheet muestre "Added" / "Registering with Byte…" / estado de Q1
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
| Quién cobra en un mercado partner | Q2 |

Evidencia a cargo del operador: se suma un paso al script de #110. Hace un aporte desde una wallet gestionada y otro desde Phantom en un mercado USDC de devnet, y registra la firma, la respuesta de la ruta partner (sin la key), `incentiveTotals` antes y después, el reintento con la misma firma (que no tiene que duplicar) y, al resolver o anular, el destino de los fondos. Resultado en `08-evidencia-devnet.md`.

## Decisiones tomadas

| Decisión | Motivo / evidencia |
|---|---|
| El incentivo es en USDC y se paga con un único `transferChecked` del usuario al ATA USDC del escrow. Prepare exige que ese ATA exista, así la transacción tiene una sola instrucción, como pide `ManagedIntents`. | Research §8: la web de Byte usa `G5` con el mint de la moneda del mercado. El escrow ya tiene ATA USDC porque Byte lo usa. |
| La dirección del escrow (`BUKuDv…`), el mint `4zMMC9…`, `Tokenkeg…` y los 6 decimales quedan fijos en código. Si `/api/bets/open` dice otro escrow, el aporte se pausa. | Mismo criterio que #110: un endpoint público alterado no puede redirigir fondos. Prototipo: `sol.escrow` = `sol.authority` = `BUKuDv…` (observado hoy). |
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
| `expiresAt` de la intención = `min(ahora + 5 min, deadline − 15 s)`. La verificación on-chain rechaza transacciones fuera de ese rango. | Una transferencia que llega después del plazo de Byte no se registraría y dejaría fondos en el escrow. Usa el margen de 15 s de `bet-builder`. |
| Un mercado se puede respaldar con la misma regla que se usa para apostar (`phase='open'`, `closes_at > now()+15s`, Byte `open`), más `quote.open`. | Ya existe en `bet-builder` y da el mismo error 409 `market_closed`. |
| Las cuentas de streamer no pueden aportar. | Mismo chequeo que `invoke` para apuestas. DESIGN §6: la vista del streamer no tiene Add. Evita que el streamer se pague a sí mismo. |
| Verificación de la transacción = `verifyManagedIntent` (una instrucción Tokenkeg con data `[12, units u64 LE, 6]` y cuentas exactas, Swig por CPI incluido). Del lado del cliente, un `validate` propio vuelve a comprobar programa, cuentas, importe y escrow antes de firmar. | El ticket pide validar como una apuesta. Usa el patrón de `validateManagedInstruction` y `verifyFinalizedUsdcPayment`. |
| Registro: se hace en el mismo `submit`. Un error ambiguo (timeout o 5xx) deja `pending` y lo reintenta un barrido del worker con la misma firma, cada vez más espaciado, hasta 10 intentos. Un 4xx deja `rejected`. | Sigue el patrón de `ByteError` (ambiguous o rejected). Reenviar la misma firma no puede contar dos veces el aporte, porque Byte identifica el aporte por la firma (si no, cualquiera podría repetirla). Lo confirma la evidencia. |
| El aporte se habilita con `PLOT_BYTE_INCENTIVES=1` (por defecto apagado). Sin eso, `byte.incentives` no existe y `canAdd=false`, pero la lectura se muestra igual. | Precedente: #110 Q1 (implementar entero y habilitar por variable después de la evidencia) y `byte-usdc.md`. Permite habilitar apuestas Byte sin el aporte si su evidencia falla. |
| Si falta saldo, el sheet muestra "You don't have enough USDC" (ya lo hace) y no ofrece recarga. | Es lo más chico. La recarga por intención está atada a apuestas (`fundingTarget`). |
| Wallet: se usa la gestionada en móvil y Phantom solo con wallet inyectada, como la apuesta Byte. | Precedente #110 Q4. AGENTS: en móvil no se asume wallet inyectada. |
| La tarjeta de mercado muestra `IncentiveBar` mientras está abierta o cerrada sin resolver, e `IncentiveResult` cuando está resuelta o anulada. `IncentiveResult` agrega el caso anulado ("Bounty refunded to backers · market voided") y, si perdió, "refunded to backers". | El ticket pide que la tarjeta muestre el resultado, y la de resolución solo la ve quien apostó. El texto de Byte: "Refunded if another side wins or the prediction is voided". |
| El bloque de incentivo va siempre aparte del resultado personal. Los textos llevan icono y palabra (☀, ✓, "Not paid", "Refunded"), no solo color. Los montos van en `X USDC` con Space Grotesk tabular. | AGENTS.md y DESIGN §5 y §7. |
| Sheet a 360 y 320 px: un botón principal abajo, con el área segura de abajo respetada. El campo de monto queda visible con el teclado abierto. Las opciones rápidas se filtran por `[min, max]`. | AGENTS.md (mobile-first, teclado, 44 px). El patrón `AmountField`/`BetSheet` ya limita `quick`. |
| UI en inglés. Textos nuevos: "Bounties are closed for this market", "Byte is unavailable. Nothing was charged.", "Registering with Byte…", "Bounty added". | DESIGN §9. |
| Tests: `byteFixture` gana `incentiveTotals`, `incentives`, `escrow`, `incentive-quote` y la ruta partner de incentivos. E2E en el arnés de `byte-usdc-bet.e2e.ts`, con `sizes` 360×800 y 320×740 y `reducedMotion`. | Patrones existentes (research §7). |
| `DESIGN.md` §6: se borran `IncentiveGoal` y "(optimistic)", que no existen, y se describe el bloque real. | Mantener la guía fiel al código. |

## Design Questions

### Q1 · ¿Por dónde pasa el dinero del aporte y qué pasa si Byte no lo registra?

La transferencia llega al escrow de Byte antes de que Byte la registre, porque el registro necesita la firma. Si la ruta partner rechaza el registro (payload distinto, plazo vencido, Swig no reconocido), el USDC del usuario queda en una wallet de Byte sin contar como incentivo.

- **A. Directo al escrow de Byte, como en la app de Byte.** El servidor registra con la key de partner. Ante un rechazo firme, el aporte queda `rejected` y el usuario ve "Byte did not record this bounty. We're getting your X USDC back; no action needed." El operador recibe una alerta (log estructurado y analytics, sin la key) y gestiona la devolución con Byte.
- **B. A través de una wallet de Plot.** El usuario paga a Plot (verificador `usdc-payment` existente), Plot transfiere al escrow y registra. Si Byte rechaza, Plot devuelve solo. Plot pasa a custodiar USDC con una wallet caliente que firma el servidor.
- **C. Como A, pero Plot devuelve desde su tesorería ante un rechazo firme**, sin esperar a Byte, y después reclama los fondos a Byte.

**Recommendation: A.** Es el mismo modelo de confianza que la app de Byte, no suma custodia ni una wallet caliente, y con el aporte apagado por defecto el riesgo se mide en devnet antes de habilitarlo. Trade-off: si Byte rechaza, la devolución depende de una gestión manual con Byte. B la automatiza, pero convierte a Plot en custodio. C protege al usuario a costa de la tesorería de Plot.

### Q2 · ¿A quién promete la UI que va el incentivo?

Byte paga el incentivo al "agente" del mercado ("{callsign} gets it only if X happens"). En un mercado creado por partner no se sabe quién cobra (probablemente la cuenta de partner de Plot). La UI actual promete "goes to @canal if X" y, al resolver, "135 USDC → @canal".

- **A. Texto neutral hasta confirmar quién cobra:** "Paid out by Byte if X wins · refunded otherwise". Al resolver: "135 USDC paid out by Byte". Cuando la evidencia confirme el destinatario, se ajusta el texto (y, si cobra Plot, se abre un issue para reenviar al streamer).
- **B. Mantener "@canal" y comprometer el reenvío:** Plot asume que cobra como partner y le pasa el incentivo al streamer en un issue siguiente. Mientras tanto, al resolver muestra "135 USDC for @canal · payout pending".
- **C. Solo lectura hasta resolver el destinatario con Byte:** no hay Add aunque el operador habilite el resto.

**Recommendation: A.** No promete un pago que Plot todavía no puede ejecutar, y la UI funciona de punta a punta. Trade-off: el incentivo pierde fuerza como apoyo al streamer hasta que se confirme. B conserva el producto pensado, pero compromete a Plot a custodiar y pagar a streamers (wallet de cobro, conciliación).

### Q3 · ¿Qué opción se puede respaldar desde Plot?

DESIGN §6 dice que en un mercado de 2 opciones una se marca como optimista y es la que recibe el incentivo. Ningún dato del mercado marca cuál es. Byte acepta incentivos en cualquier opción, así que puede haber totales en las dos (por ejemplo, desde la app de Byte).

- **A. Solo la primera opción (la optimista por convención, tono positive):** un único `IncentiveBar` con Add. Si Byte informa un incentivo en la otra opción, se muestra en una línea de texto debajo, sin Add.
- **B. Las dos opciones:** una barra y un Add por opción. Suma altura a 320 px y le da dos acciones secundarias a la tarjeta.
- **C. El streamer elige la opción optimista al crear el mercado:** columna nueva (migración aditiva), UI del streamer y valor por defecto para mercados automáticos (LoL).

**Recommendation: A.** Es el patrón de DESIGN §6 sin pedir datos nuevos, y en Twitch la primera opción suele ser el "Yes"/"Win". Trade-off: no se puede respaldar la segunda opción desde Plot, y en algunas predicciones la primera opción no es la optimista. C lo resuelve, pero agrega una migración y un flujo para el streamer.

## Resolved Design Questions

## Patterns to follow

Capacidad opcional que el consumidor chequea (`src/markets/funding.ts:20`):
```ts
if(!provider.fundingTarget||!funding?.topUpUsdc||provider.config.network!=='devnet')throw new ProviderError('USDC funding unavailable',422);
```
Propuesto en el router:
```ts
const target=providers.get(providerId.parse(req.params.providerId));
if(!target.incentives)throw new ProviderError('Bounties are not available for this market.',404,'incentives_unavailable');
res.json(await target.invoke('incentive.prepare',user,{key:req.get('Idempotency-Key'),body:req.body??{}}));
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
new ManagedIntentClient(store,api,`incentive.${wallet}`,wallet,client,validateByteIncentive,`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/incentive-intents`);
```

Tarjeta: incentivo según estado (`src/ui/components/plot-market-card.tsx:62`). Propuesto:
```tsx
{incentive&&option&&(settled
  ?<IncentiveResult incentive={incentive} outcomeTitle={label} winnerId={market.winnerId} canceled={market.chainStatus==='canceled'} recipient={recipientCopy}/>
  :<IncentiveBar incentive={incentive} outcomeTitle={label} recipient={recipientCopy} onAdd={ready&&enabled&&market.incentives?.canAdd?onAddIncentive:undefined}/>)}
```
