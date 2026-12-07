---
task: issue-110-byte-usdc-adapter
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-110-crear-y-liquidar-todos-los-mercados-con-db7p
sha: cd83ae3
---

# Design discussion · Adapter Byte USDC (issue #110, entrega 2)

## Summary of change request

Agregar un adapter `MarketProvider` de Byte en USDC (devnet), independiente del de PLOT, registrado en la fábrica y elegido por `PLOT_MARKET_PROVIDER`. Con Byte activo, todos los mercados nuevos (manuales, LoL y los que el streamer registra desde predicciones de Twitch) se crean por la API partner de Byte en USDC; apuestas, resolución, anulación, pagos y devoluciones pasan por el programa de Byte. Los mercados PLOT existentes siguen con su proveedor persistido. Producción se cambia a Byte solo con el OK del usuario, después de revisar evidencia devnet.

Restricciones de entorno para esta entrega:
- No hay `BYTE_API_KEY`/`PLOT_BYTE_API_KEY` en la máquina, ni documentación partner USDC, ni IDL. Lo conocido del programa es lo observado en el bundle público y en transacciones devnet (research §7).
- Todo merge a `main` puede desplegar: el default en código sigue siendo `solana-devnet` y no hay migraciones que el código anterior no tolere.
- La PR no toca `.github/workflows/`.

## Current State

- Todos los mercados se crean y liquidan en PLOT (puntos, sin decimales). Configurar otro proveedor hace fallar el arranque.
- La entrega 1 dejó la base: cada mercado guarda su proveedor, las lecturas, acciones y el worker despachan por ese proveedor, y existe la recarga Crossmint por intención de apuesta (FIAT → USDC con el faltante calculado en el servidor). Ningún adapter real la usa y no hay pantalla que la invoque.
- La apuesta con wallet gestionada (Crossmint/Swig) la arma el servidor, la firma Crossmint y el servidor la verifica on-chain antes de darla por buena. Phantom por deep link en móvil solo inicia sesión (firma mensajes); las transacciones de Phantom requieren wallet inyectada (navegador de escritorio o navegador interno de Phantom).
- Hay columna para el ID externo del mercado, pero nadie la escribe.
- Algunos puntos todavía crean con el proveedor PLOT fijo en lugar del predeterminado (registro manual, predicciones del streamer).

## Desired End State

- `PLOT_MARKET_PROVIDER=byte-usdc-devnet` hace que todo mercado nuevo se registre con ese proveedor y se cree en Byte con moneda USDC; el `pm_…` queda en el mercado. Sin la variable, todo sigue igual que hoy.
- Un usuario con wallet gestionada apuesta USDC en un mercado Byte desde el móvil (360/320 px): ve monto en USDC, tope vigente, comisión de red y cierre; si le falta saldo, recarga con Crossmint y vuelve a confirmar.
- Resolución y anulación se ven como resultado registrado y, por separado, como entrega de fondos (pagado / devuelto / pendiente), con apuesta, cobro total y neto en USDC.
- Un mercado PLOT abierto antes del cambio se sigue resolviendo y cobrando.
- Todo lo que depende de comportamiento de Byte no verificado falla cerrado: no se crea un mercado duplicado, no se firma una instrucción que no coincida exactamente con lo esperado y no se muestra un cobro que no se pueda ejecutar.

## What we're not doing

- Cambiar la variable efectiva de producción (lo hace el operador con OK del usuario).
- Tocar `src/ui/components/optimistic-incentive.tsx` ni el cableado de incentivos.
- Cambios en `.github/workflows/`.
- Migrar mercados PLOT existentes a Byte, ni retirar el adapter PLOT ni los paquetes PLOT (FIAT → USDC → PLOT sigue igual).
- Leer posiciones parseando cuentas `bet` on-chain (layout de 146 B desconocido).
- Construir instrucciones cuyo layout no se observó (`ClaimToken` sí se observó: research §9).
- Mercados de más de 2 opciones (regla vigente del producto).

## Qué es verificable hoy y qué no

### (a) Implementable y probable con un transporte Byte de prueba
| Pieza | Cómo se prueba sin key |
|---|---|
| Fábrica: selección por entorno, PLOT siempre registrado, Byte registrado si hay key, arranque falla si se elige Byte sin key | unit |
| Cliente partner: auth Bearer, timeout, `redirect:'error'`, errores 401/403/404/409/429/502/503 sin filtrar cuerpos ni key a logs | unit con transporte falso (patrón `byte-preload.mjs` de 8e947a0) |
| `create` → POST `currency:'usdc'`, guarda `pm_…`, conciliación ante respuesta ambigua (Q2) | unit + Postgres |
| Mapeo de estado Byte → `open/locked/resolved/canceled`, `pool`, `sides` | unit |
| `resolve` → `/resolve`, `cancel` → `/invalidate`, `lock` sin operación remota | unit |
| Config pública `/api/bets/open`: programa, mint, token program y decimales fijados en código; si difieren, el adapter se niega a crear y apostar; topes `usdcMaxBet`/`usdcMaxPool` leídos de ahí | unit |
| Armado y validación de `PlaceBetToken` (discriminador, data 33 B, cuentas, PDA `bet`, ATAs, mint, token program, monto, tope) contra la intención persistida; verificación on-chain incluida ejecución interna Swig | unit con firmas Ed25519 reales y tx simuladas |
| `fundingTarget`/`topUpUsdc` sobre la recarga por intención existente | unit + Postgres |
| Escenario mixto PLOT → Byte | unit + Postgres |
| Recorrido de apuesta USDC a 360/320 px (saldo suficiente, recarga, doble toque, cierre durante recarga, estados de liquidación) | E2E con `fixtureProvider` en USDC |

### (b) Depende de comportamiento de Byte no verificado, y cómo se protege el adapter
| Incertidumbre | Comportamiento seguro del adapter |
|---|---|
| Que la API partner acepte `currency:'usdc'` y devuelva un mercado con mint USDC | Se verifica la respuesta: moneda, mint y programa del mercado devuelto deben coincidir con los fijados; si no, el mercado no se asocia, se alerta y no se ofrecen apuestas. |
| Idempotencia de `POST /api/partner/markets` (no hay idempotency key documentada) | Nunca se reenvía tras timeout/5xx sin conciliar antes (Q2). |
| `sponsor-bet` para partners | No se usa (Q3). |
| Que `PlaceBetToken` acepte un bettor Swig (firmante por CPI) y un payer distinto | Se intenta solo con la intención validada; si la tx falla, la intención queda fallida con el error del programa y no hay débito. Se confirma con la evidencia (c). Si no funciona, se documenta en el issue y Byte queda deshabilitado para gestionadas. |
| Quién ejecuta `ClaimToken` y si `Invalidate` devuelve fondos | Seguimiento de solo lectura: la UI muestra "pendiente de pago/devolución" hasta observar la entrega; sin botón de cobro (Q5). |
| Comisión de Byte y peso temporal (`minWeight`, `weightNow`) | No se promete un cobro estimado que no viene de Byte (ver Decisiones). |
| Ventana: el programa no tiene `Lock` | Ver Q6. |

### (c) Evidencia devnet que requiere la key (la ejecuta el operador)
1. Crear mercado USDC por API partner; registrar request/response sin la key, `pm_…`, cuenta `market` y ATA del mercado.
2. Recarga Crossmint staging (FIAT → USDC) a una wallet gestionada de prueba; saldo USDC y SOL antes/después.
3. `PlaceBetToken` desde la wallet gestionada (Swig) y desde Phantom; firmas, comisiones, saldos.
4. Resolución; observar si Byte paga solo o requiere `ClaimToken`; firma del pago y saldo final en la misma wallet.
5. Anulación de otro mercado con apuesta; observar devolución y quién la ejecuta.
6. Reintento de creación con el mismo cuerpo, para saber si Byte duplica.
7. Errores 6015/6016 con montos por encima de los topes.

Se entrega como script de operador (devnet únicamente, verifica genesis antes de actuar, lee la key del entorno y nunca la imprime) que deja el resultado en `08-evidencia-devnet.md` de esta carpeta.

## Proposed End State Architecture

```text
PLOT_MARKET_PROVIDER ──► factory
                         ├─ current: byte-usdc-devnet | solana-devnet
                         └─ others : solana-devnet siempre; byte si hay key
register (manual / LoL / POST /markets) ──► plot_twitch_markets.provider_id = providers.current.id
worker / advance ──► providers.get(provider_id).lifecycle
   byte.exists   : provider_market_id; ambiguo → no reenvía, operador decide (Q2)
   byte.create   : POST /api/partner/markets {currency:'usdc'} ─► UPDATE provider_market_id
   byte.read     : GET /api/partner/markets/{pm} ─► phase/winner/pool/sides
   byte.lock     : no-op (Q6)   byte.resolve ─► /resolve   byte.cancel ─► /invalidate
   byte.payOut   : respaldo ClaimToken con sponsor Plot si Byte no pagó en ~10 min (Q5)
UI ─► provider-router ─► forMarket ─► byte.invoke('intent.place_prediction')
   ─► ManagedIntents.prepare (PlaceBetToken validado + fundRent) ─► Crossmint/Swig ─► verify on-chain
   saldo insuficiente ─► /actions/:id/onramp ─► fundingTarget/topUpUsdc ─► revalidar ─► confirmar
```

```diff
 // src/markets/factory.ts
-const provider=env.PLOT_MARKET_PROVIDER??'solana-devnet';
-if(provider!=='solana-devnet')throw new Error(...);
-return new MarketProviders(await createSolanaProvider(...));
+const wanted=env.PLOT_MARKET_PROVIDER??'solana-devnet';
+if(!KNOWN.includes(wanted))throw new Error(`Unknown PLOT_MARKET_PROVIDER: ${wanted}`);
+const plot=await createSolanaProvider(database,env,analytics);
+const key=env.PLOT_BYTE_API_KEY??env.BYTE_API_KEY;
+if(wanted==='byte-usdc-devnet'&&!key)throw new Error('byte-usdc-devnet requires BYTE_API_KEY');
+const byte=key?createByteUsdcProvider(database,env,{key,analytics}):null; // sin red al construir
+return wanted==='byte-usdc-devnet'?new MarketProviders(byte!,[plot]):new MarketProviders(plot,byte?[byte]:[]);
```

## Design Questions

### Q1 · ¿Se mergea un adapter construido sobre el contrato inferido de Byte?
La entrega 2 del plan anterior quedaba "condicionada a la especificación y un mercado de prueba". No hay spec, IDL ni key; el layout de `PlaceBetToken` sale del bundle público y de una tx devnet.
- **A.** Implementar el adapter completo contra lo observado, con guardas que fallan cerrado (config fijada, verificación de la respuesta de creación, sin reenvío ambiguo, sin cobro manual) y default `solana-devnet`. Mergear; la habilitación real es que el operador cambie la variable tras la evidencia (c).
- **B.** Mergear solo cliente partner, fábrica y creación/lectura; dejar la apuesta USDC en otra PR hasta tener evidencia devnet.
- **C.** No mergear nada hasta que Byte entregue spec/IDL.

**Recommendation: A.** El código es inerte en producción mientras la variable no cambie, y la evidencia (c) se puede correr con el mismo código mergeado. Trade-off: si Byte cambia el layout o rechaza Swig, habrá una PR de ajuste; B reduce ese riesgo pero deja el ticket a medias y obliga a una segunda ronda de UI.

### Q2 · ¿Qué hace la creación ante una respuesta ambigua (timeout, 5xx, conexión cortada)?
Byte no documenta idempotency key. El reconciliador actual reintenta un `create` sin firma pasados 120 s, lo que con Byte puede duplicar el mercado (consume el límite 429 y parte las apuestas).
- **A.** El adapter devuelve un marcador `pending:<requestId>` en vez de lanzar, así el reintento queda en manos de `landed()`. `landed()` concilia con `GET /api/partner/markets?status=open`: si hay exactamente un mercado con mismo título, opciones, moneda USDC y `closeMs` dentro de la ventana, creado después de la reserva y no asociado a otro mercado nuestro, guarda su `pm_…`. Si no hay coincidencia única, no reenvía nunca: alerta al operador y el mercado termina `never_created` al cerrar. Se envía igual un header `Idempotency-Key` derivado (inofensivo si Byte lo ignora). Errores definitivos (4xx) sí se reintentan.
- **B.** Como A, pero si tras N minutos la lista confirma que no existe, reenviar automáticamente.
- **C.** Sin conciliación automática: toda ambigüedad queda para el operador.

**Recommendation: A.** No duplica dinero ni mercados y no requiere migración (usa `plot_chain_commands` y `provider_market_id`). Trade-off: un timeout real sin mercado creado deja esa predicción sin mercado Plot; B lo recupera, pero apuesta a que la lista de Byte sea consistente, cosa que no está verificada.

### Q3 · ¿Por dónde va la transacción de apuesta y quién paga SOL (fee y rent de la cuenta `bet`, ~146 B)?
- **A.** El servidor arma `PlaceBetToken` con bettor = wallet del usuario y payer = la misma wallet, cubriendo el SOL con el `fundRent` existente (Plot otorga el rent como hoy en PLOT). Un único camino validado por nuestra política para gestionada y Phantom.
- **B.** Usar `POST /api/predictions/{id}/sponsor-bet` (Byte paga como `feePayer`) y validar la tx que devuelve Byte.
- **C.** A para gestionada, B para Phantom.

**Recommendation: A.** El camino patrocinado arma una tx con el bettor como firmante de primer nivel, que una smart wallet Swig no puede firmar así; además no se observó ninguna tx patrocinada en devnet y no sabemos si aplica a partners. Trade-off: Plot paga el rent de cada apuesta Byte (si `ClaimToken` cierra la cuenta, ese rent podría ir al usuario o a Byte; se mide en la evidencia).

### Q4 · Phantom por deep link en móvil: ¿se implementa la firma de transacciones en este issue?
Hoy el deep link de Phantom solo firma mensajes. Las apuestas de Phantom funcionan con wallet inyectada (escritorio o navegador interno de Phantom).
- **A.** No. En móvil sin wallet inyectada, las apuestas Byte van por la wallet gestionada; al usuario de Phantom se le ofrece "Abrir en Phantom" (navegador interno, camino inyectado existente). Se documenta en el issue y se abre un issue aparte para `signAndSendTransaction` por deep link.
- **B.** Sí, implementar firma de transacciones por deep link (cifrado de sesión, redirect, recuperación) en esta PR.

**Recommendation: A.** Es lo más chico que cumple el CA ("si no se acepta alguna, el issue lo documenta") y no mezcla un protocolo nuevo de firma con un proveedor nuevo. Trade-off: un usuario Phantom en el navegador del sistema cambia de app para apostar.

### Q5 · Liquidación USDC: ¿cómo se modela el cobro mientras no se sabe quién ejecuta `ClaimToken` ni si `Invalidate` devuelve?
- **A.** Solo lectura: el adapter omite `payOut`. La posición muestra el resultado registrado y, por separado, "Pago pendiente de Byte" / "Pagado" / "Devuelto", según se observe la cuenta `bet` cerrada o la transferencia USDC a la wallet. Si pasado un umbral (p. ej. 30 min) no hubo entrega, se alerta al operador. No hay botón de cobro. Tras la evidencia, si hace falta `ClaimToken`, se agrega una intención de cobro en otra PR.
- **B.** Implementar ya una intención `claim` con `ClaimToken` inferido (`sha256("global:claim_token")[:8]` y cuentas supuestas).
- **C.** Que Plot ejecute el cobro por el usuario con una wallet propia (`payOut`).

**Recommendation: A.** No se firma una instrucción cuyo layout no se observó, y el usuario ve el estado real de sus fondos. Trade-off: si Byte requiere cobro manual, los ganadores esperan hasta la PR siguiente; la habilitación en producción ya depende de esa evidencia, así que no afecta a usuarios reales.

### Q6 · El programa no tiene `Lock`: ¿qué pasa cuando el streamer cierra antes la predicción de Twitch?
El mercado Byte se abre con `windowSecs` = cierre previsto; si el streamer bloquea antes en Twitch, el mercado Byte sigue aceptando apuestas on-chain hasta `closeMs` (desde el frontend de Byte o directo al programa).
- **A.** Plot deja de ofrecer y de preparar apuestas apenas el mercado pasa a `locked` (ya lo hace por fase); la ventana on-chain se respeta tal cual y se documenta el riesgo. `lock` del adapter no hace nada remoto.
- **B.** Al bloqueo anticipado, invalidar el mercado Byte (devuelve todo y anula la predicción).
- **C.** Crear los mercados de predicciones de Twitch con una ventana más corta que el cierre previsto (p. ej. −30 s) para acotar la exposición.

**Recommendation: A.** Es el comportamiento actual de Plot para su propia UI y no destruye mercados válidos. Trade-off: quien apueste por fuera de Plot en ese hueco puede tener información del stream; B lo elimina pero anula todas las predicciones que el streamer bloquee antes.

## Resolved Design Questions

- **Q1 · Alcance → A, adapter completo.** Se implementa todo contra el contrato observado, con guardas que fallan cerrado y default `solana-devnet`; la habilitación real es que el operador cambie la variable tras la evidencia devnet. Descartadas: B (solo crear/leer, deja el ticket a medias) y C (esperar a Byte).
- **Q2 · Creación ambigua → C, todo al operador.** Ante timeout, 5xx o conexión cortada el adapter no reenvía nunca ni concilia solo: la creación queda en estado ambiguo (persistido), se alerta al operador (log estructurado + analytics, sin la key) y el mercado no ofrece apuestas. El operador la resuelve con una herramienta explícita: asociar un `pm_…` que verificó en Byte (se valida que sea USDC, mismas opciones y no asociado a otro mercado) o declarar que no existe para habilitar un único reenvío. Errores definitivos 4xx no son ambiguos. Patrón: `send(...,'create')` registra `ambiguous:<requestId>` como firma; `landed('ambiguous:…')` devuelve `true` (no reenvía) hasta que el operador lo cambia. Descartadas: A (conciliación automática por lista, depende de consistencia no verificada) y B (reenvío temporizado, puede duplicar).
- **Q3 · Transacción de apuesta → A.** El servidor arma `PlaceBetToken` con bettor = payer = wallet del usuario; el SOL (rent de `bet` y, si falta, ATA) se cubre con `fundRent` existente. Al cobrar, `ClaimToken` devuelve ese rent al `rent_payer` (= usuario). Descartadas: `sponsor-bet` (incompatible con Swig, no observado) y mixto.
- **Q4 · Phantom deep link → A, no en este issue.** En móvil sin wallet inyectada, la apuesta Byte va por la wallet gestionada; a usuarios Phantom se les ofrece abrir el navegador interno de Phantom. Se documenta en el issue y se abre un issue aparte para firma de transacciones por deep link.
- **Q5 · Entrega de fondos → seguir + respaldo.** Investigado (research §9): `ClaimToken` es permissionless, paga siempre al ATA del `bettor` guardado en `bet`, cierra `bet` devolviendo el rent al `rent_payer`, y Byte lo ejecuta solo 1–2 s después de `Resolve`/`Invalidate` (sponsor `8NR76x…` para tokens), también como devolución en mercados inválidos. Plot muestra el resultado y, por separado, "Pago pendiente / Pagado / Devuelto" según lo observado on-chain (cuenta `bet` cerrada + transferencia al ATA). El adapter implementa `payOut`: si pasados ~10 min de la resolución/anulación quedan apuestas de Plot sin cobrar, el worker ejecuta `ClaimToken` (más `CreateIdempotent` del ATA si falta) con la wallet sponsor de Plot como fee payer; los fondos van al apostador. Descartadas: solo seguir (depende de acción manual si Byte falla) y botón de cobro del usuario.
- **Q6 · Sin Lock → A.** Plot deja de ofrecer y preparar apuestas al pasar a `locked`; la ventana on-chain sigue hasta `closeMs`; `lock` del adapter no hace nada remoto. Se documenta el riesgo de apuestas externas en ese hueco.

Siguiente fase: specs (04 funcional, 05 técnica, 06 tareas).

## Decisiones tomadas

| Decisión | Motivo |
|---|---|
| ID de proveedor `byte-usdc-devnet`. | Sigue el patrón `solana-devnet` (red explícita en el ID). |
| Default en código sigue `solana-devnet`; `.env.example` lo mantiene y documenta `byte-usdc-devnet` comentado. | Todo merge a `main` puede desplegar; el cambio efectivo es del operador con OK del usuario. |
| Elegir Byte sin key hace fallar el arranque; con key y default PLOT, Byte se registra como "otro" para seguir atendiendo sus mercados. | Mismo patrón de la fábrica (valor desconocido falla); un mercado Byte nunca queda huérfano al volver a PLOT. |
| La key se lee de `PLOT_BYTE_API_KEY` y, si falta, de `BYTE_API_KEY`; nunca se loguea ni llega al bundle; los errores de Byte no reenvían su cuerpo. | El ticket nombra ambas; patrón del cliente histórico. |
| Construir el adapter no hace llamadas de red; un fallo de Byte devuelve 503 en sus mercados y no frena el worker ni a PLOT. | `forMarket`/worker ya aíslan errores por mercado (plan entrega 1, punto 2). |
| Registro manual y `POST /markets` usan `providers.current.config.id` en lugar de `plot.config.id`. | El ticket: todos los mercados pasan por Byte; LoL ya usa `current`. |
| Paquetes PLOT, `/config`, `/packages` y la wallet gestionada siguen en PLOT. | Decisión previa del usuario: se conserva FIAT → USDC → PLOT. **Corrección (2026-12-06): se entendió mal.** La decisión era conservar ese flujo *con el proveedor PLOT*. Cada adapter trae su compra, y con Byte activo el saldo y la compra son USDC (Crossmint). Ver `BYTE_MARKETS.md`. |
| Sin migración: `provider_id` (texto) y `provider_market_id` (índice único parcial) ya existen; el adapter escribe `provider_market_id` con `WHERE provider_market_id IS NULL`. | Compatible con el código anterior; el reconciliador no cambia. |
| `create` devuelve el `pm_…` como "firma"; `landed(pm_…)` = el mercado existe en Byte. | Encaja en `claim`/`send` sin tocar el reconciliador. |
| Programa, mint `4zMMC9…`, token program `Tokenkeg…` y 6 decimales quedan fijos en código; la config pública solo aporta topes, y si contradice lo fijado el adapter se niega a operar. | Un endpoint público alterado no puede redirigir fondos. |
| `usdcMaxBet`/`usdcMaxPool` se leen de `/api/bets/open` con caché corta (60 s); si no se puede leer, la apuesta se rechaza. Mínimo 0,1 USDC (100000 unidades, mínimo del cliente Byte). | CA del ticket (topes no fijos); fallar cerrado. |
| `minWeight` = peso cotizado al preparar; si el programa responde 6007, se vuelve a cotizar y se pide confirmación de nuevo. 6015/6016 se muestran como tope de apuesta / pozo lleno. | Patrón de la entrega 1: tras un cambio, revalidar y confirmar. |
| No se muestra cobro estimado calculado por Plot; se muestra la cuota que publique Byte para el mercado (`odds`) si está, y tras la liquidación apuesta, cobro total y neto observados, en USDC. | El pago depende del peso temporal y de comisiones de Byte no documentadas; AGENTS.md pide unidades explícitas y resultado personal separado. |
| Posiciones: salen de las intenciones verificadas de Plot más los pozos del GET partner; no se parsean cuentas `bet`. | Layout desconocido; las apuestas hechas desde Plot son las que Plot muestra. |
| `read()`: `open` + pasado `closeMs` → `locked`; `resolved` → `resolved` con ganador mapeado; `invalid` → `canceled`; `sides` = opciones con pozo > 0. | Necesario para que el reconciliador existente (cancelar vacío o de un solo lado, resolver tras cierre) funcione igual. |
| Opciones Twitch → Byte por posición, con las etiquetas como texto; `windowSecs` fuera de 60..604800 hace fallar la creación y el mercado termina `never_created`. | Regla de 2 opciones vigente; límites del API partner histórico. |
| Recarga: el adapter implementa `fundingTarget`/`topUpUsdc` y la pantalla de apuesta usa `/actions/:id/onramp` cuando falta saldo; tras acreditarse, revalida y pide confirmación. | Flujo ya decidido en la entrega 1. |
| Tests: transporte Byte falso (patrón `byte-preload.mjs`) en unit; E2E con `fixtureProvider` en USDC a 360 y 320 px. | El servidor E2E inyecta el proveedor; `PLOT_MARKET_PROVIDER` no interviene. |
| Docs: `BYTE_MARKETS.md` se reescribe para USDC y `docs/deployment/` agrega variables, pasos de habilitación, rollback (volver a `solana-devnet` manteniendo la key) y el checklist de evidencia. | CA de configuración de producción sin cambiar el valor efectivo. |

## Patterns to follow

Reserva antes de enviar y reintento solo con evidencia (`src/cloud/plot/twitch.ts`, `claim`):
```ts
if(prior.signature){if(!chain.landed||await chain.landed(prior.signature))return false;}
```
Propuesto en el adapter (Q2 A):
```ts
async create(input){
  const requestId=stableId(input);           // hash de broadcaster+prediction
  try{const m=await partner.create({...,currency:'usdc'},{idempotencyKey:requestId});
      assertUsdcMarket(m); await saveProviderMarketId(input,m.id); return m.id;}
  catch(e){if(isAmbiguous(e))return `pending:${requestId}`; throw e;}
}
async landed(ref){
  if(ref.startsWith('pm_'))return !!await partner.get(ref);
  const match=await partner.findUnique(expectedFor(ref));
  if(match)await saveProviderMarketId(...,match.id); else alertOperator(ref);
  return true;                                // nunca reenviar tras ambigüedad
}
```
Validación de la instrucción contra la intención (`src/plot/plot-transaction-policy.ts`): derivar PDAs, comparar cuentas, discriminador y data byte a byte. El adapter Byte agrega su propia política `byte-place-bet-token-policy` con el mismo estilo (cuentas en orden, mint y token program fijos, monto ≤ tope, PDA `["bet",market,bettor,nonce_le]`).
