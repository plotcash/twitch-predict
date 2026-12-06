---
task: issue-124-byte-live-e2e
type: spec-funcional
design: 03-design-discussion-byte-live-e2e.md
---

# Spec funcional: flujo Byte en el live suite (#124)

Comportamiento observable para quien corre `npm run test:live` (el operador, `ram4-dev`) y para el streamer de plot.cash. El agente no corre el live suite: cada CA del live suite se verifica sin red con typecheck, unit tests de los helpers puros y `--list` (ver `05-spec-tecnica.md`, tabla CA → test).

Glosario: **mercado A** = el del test de resolución; **mercado B** = el del test de anulación; **opción respaldable** = Sí (radio `name="backed"` del composer, default opción 1); **contraparte** = keypair de devnet que apuesta No directo en Byte.

## Variables del flujo Byte

| Variable | Default | Regla |
|---|---|---|
| `PLOT_LIVE_BYTE_AMOUNT` | `1` | USDC decimal, ≥ 0.1 y como mucho 6 decimales |
| `PLOT_LIVE_BYTE_COUNTER_AMOUNT` | `1` | igual que arriba |
| `PLOT_LIVE_BYTE_BOUNTY` | vacío = `Min` del sheet `Add bounty` | igual que arriba si se define |
| `PLOT_LIVE_BYTE_WINDOW` | `300` | entero de segundos, 60–1800 |
| `PLOT_LIVE_BYTE_COUNTER_KEYPAIR` | sin definir | ruta a un JSON de keypair Solana **fuera del repo** |
| `PLOT_LIVE_RPC_URL` | `https://api.devnet.solana.com` | RPC de devnet (se verifica el génesis) |

## Criterios de aceptación

### Configuración y skips

**CA-1 · Variables inválidas fallan al cargar.**
Dado un valor inválido en una variable de la tabla (p. ej. `PLOT_LIVE_BYTE_AMOUNT=0.05`, `PLOT_LIVE_BYTE_WINDOW=30`, `PLOT_LIVE_BYTE_AMOUNT=1.0000001`),
Cuando se carga el spec Byte (incluso con `--list`),
Entonces falla con un mensaje que nombra la variable y la regla (p. ej. `PLOT_LIVE_BYTE_AMOUNT must be a USDC amount of at least 0.1 with up to 6 decimals`), sin abrir navegadores.

**CA-2 · El keypair dentro del repo se rechaza.**
Dado `PLOT_LIVE_BYTE_COUNTER_KEYPAIR` apuntando a un archivo dentro del repo,
Cuando se carga el spec Byte,
Entonces falla con `PLOT_LIVE_BYTE_COUNTER_KEYPAIR must point outside the repository`, y el mensaje no incluye el contenido del archivo.

**CA-3 · Sin contraparte, la resolución se saltea y la anulación corre.**
Dado que `PLOT_LIVE_BYTE_COUNTER_KEYPAIR` no está definida,
Cuando corre el spec Byte,
Entonces el test de resolución termina salteado, antes de crear un mercado, con `Byte resolution skipped: set PLOT_LIVE_BYTE_COUNTER_KEYPAIR to a funded devnet keypair (outside the repo) to bet on No`, y el test de anulación corre.

**CA-4 · Con PLOT, el flujo Byte se saltea con mensaje claro.**
Dado plot.cash creando mercados PLOT (`providerId` ausente o `solana-devnet`),
Cuando un test Byte crea su mercado,
Entonces termina salteado con `Byte flow skipped: plot.cash created a solana-devnet market (PLOT_MARKET_PROVIDER is not byte-usdc-devnet)`, sin apostar ni agregar bounty. El mercado vacío se cancela solo al cierre.

**CA-5 · Con Byte, el spec PLOT se saltea.**
Dado plot.cash creando mercados Byte,
Cuando el spec PLOT crea su mercado,
Entonces termina salteado con `PLOT flow skipped: plot.cash created a byte-usdc-devnet market; run byte-live instead`, sin apostar.

**CA-6 · Con PLOT, el spec PLOT se comporta como hoy.**
Dado plot.cash con PLOT,
Cuando corre el spec PLOT,
Entonces recorre los mismos pasos, textos y anotaciones que antes del cambio (crear, apostar `PLOT_LIVE_AMOUNT` PLOT, My bets, cerrar, cancelación, reembolso sin comisiones, `bet-requests.txt`, `bet-stage`).

**CA-7 · Listado sin red.**
Dado ningún `PLOT_LIVE_*` ni `PLOT_*_CDP` definido,
Cuando se corre `npx playwright test -c playwright.live.config.ts --list`,
Entonces lista los tests de `plot-live.live.ts` y los dos de `byte-live.live.ts` (`byte market resolves and pays: …` y `byte market voids and refunds: …`) sin abrir navegadores ni conectarse a la red.

### Test A: resolución con pago

**CA-8 · Creación vinculada a Byte.**
Dado plot.cash con `PLOT_MARKET_PROVIDER=byte-usdc-devnet` y el streamer conectado,
Cuando el streamer crea un mercado Sí/No con ventana `PLOT_LIVE_BYTE_WINDOW`,
Entonces el mercado listado por `/api/plot/v1/markets` queda con `providerId: 'byte-usdc-devnet'`, `chainStatus: 'open'` y `venue` no nulo (prueba de que tiene un `pm_…` vinculado); si `venue` sigue nulo a los 90 s, falla con `the Byte market must be linked to a pm_… (venue is null)`. El reporte anota `byte-market: <venue.account>`.

**CA-9 · Bounty: el total de la opción sube.**
Dado el mercado A abierto con `incentives.canAdd: true`,
Cuando el viewer toca `Add USDC bounty to Sí` y confirma el monto (el `Min` del sheet o `PLOT_LIVE_BYTE_BOUNTY`),
Entonces aparece `Bounty added: …`, el total de Sí en `incentives.options` de `/markets` queda en el anterior + monto, y la card muestra ese total en `Sí bounty … USDC`. Si aparece `Byte did not record this bounty…`, el test falla con ese texto.

**CA-10 · Bounties apagados: se saltean con anotación.**
Dado `incentives.canAdd: false` en el mercado,
Cuando el test llega al paso del bounty,
Entonces lo saltea, anota `bounty: skipped (PLOT_BYTE_INCENTIVES is off)` una vez, y sigue con la apuesta. Las aserciones de bounty de la resolución o anulación también se saltean.

**CA-11 · Apuesta en USDC desde la wallet gestionada.**
Dado el viewer con wallet gestionada y saldo suficiente,
Cuando apuesta `PLOT_LIVE_BYTE_AMOUNT` en Sí desde el sheet (`USDC to bet`, `Confirm bet`),
Entonces la card muestra `you bet {monto} USDC` y My bets muestra `Your bet on {título}` con `{monto} USDC`. Si Crossmint pide el código por email, se usa el mismo mecanismo del spec PLOT (`Send code`, `PLOT_LIVE_OTP_FILE`, 5 min). Un error visible del sheet o del panel falla el test con su texto.

**CA-12 · Recarga cuando falta USDC.**
Dado el viewer con menos USDC que el monto,
Cuando el sheet muestra `Add {faltante} USDC by card`,
Entonces el suite lo toca, imprime una vez `[live] the viewer needs USDC: finish the Crossmint card checkout in the viewer window`, anota `top-up: Crossmint card checkout`, espera `Your USDC arrived.` hasta el cierre del mercado, y sigue con la apuesta (CA-11). Si no llega antes del cierre, falla con `the USDC top-up did not arrive before the market closed`. Con saldo suficiente, no toca la recarga.

**CA-13 · Contraparte en No contada por Byte antes del cierre.**
Dado el mercado A con la apuesta del viewer,
Cuando el suite apuesta `PLOT_LIVE_BYTE_COUNTER_AMOUNT` en No desde la contraparte,
Entonces espera a que `options[No].stake > 0` en `/markets` hasta 30 s antes del cierre; si no llega, falla con `Byte has not counted the bet on No: the market would be canceled as one-sided`. Si el RPC no es devnet, falla con `PLOT_LIVE_RPC_URL is not Solana devnet (genesis mismatch)` antes de firmar. Ningún log, anotación ni error contiene la clave privada.

**CA-14 · El streamer resuelve con Sí.**
Dado el mercado A con stake en las dos opciones,
Cuando el streamer toca `Close bets`, espera `Bets closed` (al vencer la ventana on-chain), elige Sí y toca `Confirm winner`,
Entonces la consola muestra `Settling` o `Resolved` y, al liquidar, `Winner: Sí`.

**CA-15 · Resultado del mercado separado del personal, en USDC.**
Dado el mercado A resuelto con Sí,
Cuando el viewer abre My bets,
Entonces la tarjeta `Resolution of {título}`:
- en `Market result`, muestra Sí con `Won` y No con `Lost` (texto, no solo color);
- en `Your result`, muestra `Your net profit`;
- en el recibo, `Your bet` = monto apostado en USDC, `Total payout (includes stake)` en USDC y `Net` en USDC con neto = cobro − apuesta y neto > 0;
- espera hasta 12 min (pago de Byte o respaldo del worker) a `Paid to your wallet`;
- con bounty, `Bounty result` muestra `… paid out by Byte`.

### Test B: anulación con devolución

**CA-16 · Anulación con devolución de apuesta y bounty.**
Dado el mercado B (creado como en CA-8) y el saldo USDC del viewer anotado antes del bounty,
Cuando el viewer agrega un bounty a Sí (CA-9), apuesta en Sí (CA-11) y el streamer toca `Close bets`,
Entonces la consola muestra `Canceled` y `Canceled · every bet was refunded`, y en My bets: `Voided` en cada opción, `Bet refunded · No gain or loss`, `Total payout (refund)` = apuesta, `Net` = `0 USDC`, `Refunded to your wallet` y, con bounty, `… refunded to backers · market voided`.

**CA-17 · El saldo USDC vuelve.**
Dado el CA-16,
Cuando pasa la devolución,
Entonces el saldo USDC del viewer (el `balance` de `/api/plot/v1/account?providerId=byte-usdc-devnet` que pide la app) vuelve al valor anotado en hasta 10 min; si no, falla con `USDC balance did not return: expected {antes} USDC, got {después} USDC ({diferencia} USDC)`.

**CA-18 · Orden y tiempos.**
Dado el spec Byte,
Cuando corre completo,
Entonces A corre antes que B en serie con las mismas conexiones de navegador, cada test tiene 25 min de límite, la config global (`playwright.live.config.ts`) no cambia, y el reporte JSON (`test-results/plot-live.json`) incluye la duración de cada paso.

### UI Byte: consola del streamer

**CA-19 · Pozos Byte en USDC en la consola del streamer.**
Dado un mercado Byte (`asset` USDC, 6 decimales) con stakes `1000000` y `250000`,
Cuando el streamer lo ve en `Streamer console` con apuestas abiertas, en `Bets closed` (radios de ganador) y resuelto,
Entonces cada opción muestra `1 USDC` y `0.25 USDC`; ningún texto de esa tarjeta dice `PLOT`; la etiqueta de resultado sigue diciendo `Winner · 1 USDC` / `Lost · 0.25 USDC`.

**CA-20 · Mercados PLOT sin cambios.**
Dado un mercado sin `asset` o con `asset` PLOT y stake `100`,
Cuando el streamer lo ve,
Entonces muestra `100 PLOT`, como hoy.

**CA-21 · Anchos móviles.**
Dado el CA-19,
Cuando se ve a 360×800 y a 320×740,
Entonces el texto de la opción y el monto se leen completos (sin desborde horizontal: `scrollWidth ≤ innerWidth`), los botones `Close bets`, `Confirm winner` y `Cancel and refund` miden al menos 44 px de alto y se respeta `prefers-reduced-motion`.

### Documentación

**CA-22 · README del live suite.**
Dado `tests/live/README.md`,
Cuando alguien lo lee,
Entonces explica: qué recorre el flujo Byte (A y B), cómo correrlo (`npm run test:live -- byte-live`, con relay), todas las variables de la tabla de arriba, cómo preparar las cuentas (viewer con email y USDC, contraparte con USDC y SOL fuera del repo), los fondos de devnet por corrida (tabla de abajo), la recarga manual con la tarjeta de prueba de Crossmint staging, que con PLOT el flujo Byte se saltea y viceversa, y que el suite nunca corre en CI.

**CA-23 · Doc de despliegue.**
Dado `docs/deployment/byte-usdc.md`,
Cuando se lee "Habilitación",
Entonces agrega un paso posterior a la verificación: correr el flujo Byte del live suite (`tests/live/README.md`) después de `PLOT_BYTE_INCENTIVES=1` y adjuntar `test-results/plot-live.json` o capturas. El checklist de evidencia queda sin marcar y el texto "pendiente del operador" se mantiene (`tests/byte-docs.test.ts`).

## Fondos de devnet por corrida completa (A + B, defaults)

| Cuenta | Necesita antes | Gasta | Recupera |
|---|---|---|---|
| Viewer (wallet gestionada) | ≈ 2 USDC + 2 × bounty mínimo | 2 apuestas + 2 bounties | las dos apuestas, el bounty de B, el de A (gana Sí) y lo de la contraparte menos lo que cobra Byte |
| Contraparte (keypair) | ≥ 1 USDC + ≈ 0,01 SOL | 1 USDC + ≈ 0,002 SOL (rent y comisión) | nada (pierde) |
| Sponsor de Plot | SOL | rent de dos cuentas `bet` del viewer | — |

## Pasos manuales de `ram4-dev` (van en la PR)

La PR no se encola: queda en `agent:review` hasta que se hagan.

1. Correr `scripts/byte-devnet-evidence.ts` y `scripts/byte-devnet-evidence.ts --incentive` en devnet y commitear los dos `08-evidencia-devnet.md` (issues 110 y 111) sin la key, con el checklist completo de `docs/deployment/byte-usdc.md`, incluyendo Swig como bettor y la respuesta de la ruta partner `/incentives`.
2. Si Byte rechaza Swig: documentarlo en el issue, no habilitar Byte para wallets gestionadas y redefinir el alcance.
3. Con la evidencia OK: `PLOT_MARKET_PROVIDER=byte-usdc-devnet` en API y worker, reiniciar los dos juntos, y verificar en la base que un mercado nuevo queda con `provider_id='byte-usdc-devnet'` y `provider_market_id` = `pm_…` (el live suite solo prueba `venue` no nulo) y que los mercados PLOT abiertos se siguen resolviendo y pagando con PLOT.
4. `PLOT_BYTE_INCENTIVES=1` en API y worker, y reiniciar.
5. Preparar la contraparte: keypair de devnet fuera del repo con USDC y SOL (`PLOT_LIVE_BYTE_COUNTER_KEYPAIR`, puede ser el de `BYTE_EVIDENCE_KEYPAIR_FILE`), y el viewer con USDC o listo para recargar.
6. Correr `npm run test:live` (los dos specs, con relay) y adjuntar `test-results/plot-live.json` o capturas en la PR o el issue.
7. Revisar en los logs que no aparezcan `byte_incentive_rejected` ni creaciones ambiguas sin resolver (`scripts/byte-ambiguous.ts`).

## Qué queda afuera

- Exponer el `pm_…` en una API (lo verifica el operador en la base, paso 3).
- Automatizar el checkout de Crossmint o el código por email.
- Phantom en el live suite; topes 6015/6016, reintentos idempotentes y creación ambigua (son del script de evidencia).
- El camino perdedor del viewer en vivo (cubierto por los E2E de harness existentes).
- Rediseñar la etapa `Closing` de Byte o acortar la ventana on-chain.
- Migraciones, cambios en el programa PLOT, variables de producción o la key.
- Correr el live suite o el script de evidencia desde el agente.
- Otros bugs de UI Byte no encontrados al diseñar: si aparecen durante la implementación, se arreglan con el mismo patrón que CA-19 a CA-21 (unit test + E2E de harness a 360 y 320 px) y se agregan acá como CA nuevos.
