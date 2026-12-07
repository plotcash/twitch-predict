# #124 Probar Byte (USDC + incentivos) de punta a punta y habilitarlo en plot.cash

## Problema

El código de Byte USDC (#110, #121) y de los bounties de Byte (#111, #123) ya está en `main` y desplegado en plot.cash, pero nadie lo usa: producción sigue creando mercados PLOT.

- La API y el worker tienen la key de Byte cargada, pero `PLOT_MARKET_PROVIDER` no está definida, así que queda el default `solana-devnet` (PLOT). `PLOT_BYTE_INCENTIVES` tampoco está definida, así que no hay Add bounty.
- Byte nunca se probó contra Byte real. Los E2E (`tests/byte-usdc-bet.e2e.ts`, `tests/byte-incentives.e2e.ts`) corren contra un harness con la API mockeada y un transport falso de Byte.
- La evidencia devnet que pide `docs/deployment/byte-usdc.md` (checklist e incentivos) sigue sin hacerse. Los `07-progreso.md` de los issues 110 y 111 la marcan como "pendiente fuera de la PR".
- Sigue abierto el riesgo principal: que Byte rechace la wallet gestionada (Swig) como bettor. Si pasa eso, Byte no sirve para el login con Google o email.

## Resultado esperado

plot.cash crea y liquida los mercados nuevos con Byte en USDC, con bounties habilitados, y hay pruebas de que funciona con Byte real de punta a punta:

- evidencia devnet completa de apuestas e incentivos;
- un flujo del live suite que recorre en plot.cash el ciclo de vida de un mercado Byte: creación, apuesta en USDC, bounty, resolución con pago, y anulación con devolución.

## Criterios de aceptación

### Parte del agente (PR)
- [ ] El live suite (`tests/live/`, `playwright.live.config.ts`) tiene un flujo Byte que, contra plot.cash con Byte habilitado:
  - [ ] el streamer crea un mercado y queda con `providerId: 'byte-usdc-devnet'` y un `pm_…`;
  - [ ] el viewer con la wallet gestionada (Crossmint/Swig) apuesta en USDC; si le falta USDC, pasa por la recarga;
  - [ ] el viewer agrega un bounty a una opción, y el total de incentivos de esa opción sube en la card;
  - [ ] se resuelve, y en la misma wallet se ven la apuesta, el cobro total y la ganancia o pérdida neta en USDC; ganador y perdedor se distinguen del resultado personal;
  - [ ] se anula otro mercado con una apuesta y un bounty, y vuelven los dos;
  - [ ] el flujo se saltea con un mensaje claro si el mercado creado no es Byte, para que el suite siga sirviendo con PLOT.
- [ ] `tests/live/README.md` explica cómo correr el flujo Byte y qué fondos de devnet gasta.
- [ ] Si la evidencia o el live suite muestran bugs en el adapter o en la UI de Byte, se arreglan en esta PR con sus tests unitarios y E2E de harness.
- [ ] El agente **no** corre `npm run test:live` ni el script de evidencia, ni toca producción o secretos (lo prohíbe el perfil). La PR lista los pasos manuales de abajo, así que no se encola: queda en `agent:review` hasta que `ram4-dev` los haga.

### Parte de `ram4-dev` (con la key y acceso a producción)
- [ ] Correr `scripts/byte-devnet-evidence.ts` y `scripts/byte-devnet-evidence.ts --incentive` en devnet. Commitear los dos `08-evidencia-devnet.md` (110 y 111) sin la key, con el checklist completo de `docs/deployment/byte-usdc.md`, incluyendo **Swig como bettor** y la respuesta de la ruta partner `/incentives`.
- [ ] Si Byte rechaza Swig: documentarlo acá, no habilitar Byte para wallets gestionadas y redefinir el alcance.
- [ ] Con la evidencia OK: `PLOT_MARKET_PROVIDER=byte-usdc-devnet` en la API y el worker, y reiniciar los dos juntos. Verificar que un mercado nuevo quede con `provider_id='byte-usdc-devnet'` y que los mercados PLOT abiertos se sigan resolviendo y pagando con PLOT.
- [ ] Después: `PLOT_BYTE_INCENTIVES=1` en la API y el worker, y reiniciar.
- [ ] Correr `live-browsers run -- npm run test:live` con el flujo Byte de la PR y adjuntar el resultado (capturas o `test-results/plot-live.json`) en la PR o en este issue.
- [ ] Revisar en los logs que no aparezca `byte_incentive_rejected` ni errores de creación ambigua sin resolver (`scripts/byte-ambiguous.ts`).

## Módulos y estado

- De este issue: `tests/live/**`, `playwright.live.config.ts` y, solo para arreglar bugs que aparezcan, `src/markets/byte/**` y la UI de mercados Byte.
- No le pertenece: las variables de entorno de producción ni la key. Son de `ram4-dev`, por los pasos de arriba.
- No cambia el programa on-chain de PLOT ni agrega migraciones, salvo que un bug lo exija, y en ese caso la migración tiene que funcionar con el código anterior.

## Contexto

- Despliegue, habilitación, rollback y checklist: `docs/deployment/byte-usdc.md`.
- Cómo funciona Byte: `BYTE_MARKETS.md`.
- Script de evidencia: `scripts/byte-devnet-evidence.ts` (devnet, nunca en CI; no imprime la key).
- Live suite actual (PLOT): `tests/live/plot-live.live.ts`, `tests/live/bet-step.ts`.
- Rollback: volver a `PLOT_MARKET_PROVIDER=solana-devnet` y mantener la key mientras haya mercados Byte sin liquidar.
- Decisión del usuario: el objetivo es terminar de probar Byte de punta a punta, con USDC e incentivos, y dejarlo andando en plot.cash.

Depende de: ninguno

