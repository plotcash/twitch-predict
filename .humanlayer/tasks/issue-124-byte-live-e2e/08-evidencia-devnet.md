# Evidencia devnet: Byte en plot.cash (live suite)

> Devnet, 2026-12-06 (UTC). Datos de prueba, no de producción real. Sin claves: la key de Byte quedó en el entorno de API y worker y no aparece acá.

## Resultado

**Byte no quedó habilitado.** Con `PLOT_MARKET_PROVIDER=byte-usdc-devnet` y `PLOT_BYTE_INCENTIVES=1`, Byte crea el mercado, pero Plot no puede leer su respuesta y lo marca como creación ambigua. Ningún mercado Byte queda enlazado a su `pm_…`, así que no se puede apostar. Hice rollback a `solana-devnet` sin `PLOT_BYTE_INCENTIVES` y **la key sigue cargada**. **Swig no se llegó a probar**: el flujo corta antes de la apuesta.

| Hora (UTC) | Cambio en API y worker (`plot-api.env`, `plot-worker.env`, con backup `*.bak-byte-<ts>`) | Estado |
| --- | --- | --- |
| 01:05 | `PLOT_MARKET_PROVIDER=byte-usdc-devnet` | API healthy, worker estable, 0 reinicios |
| 01:09 | `PLOT_BYTE_INCENTIVES=1` | API healthy, worker estable, 0 reinicios |
| 01:13–01:15 | Rollback: `PLOT_MARKET_PROVIDER=solana-devnet` y sin `PLOT_BYTE_INCENTIVES` | API healthy, worker estable, 0 reinicios; `BYTE_API_KEY` sigue cargada |

Imagen en producción: `ghcr.io/plotcash/plot:0c441c3` (main). Los recreates de API y worker tomaron el lock de `plot-deploy.sh`.

## Bug: Byte manda `weightNow` con decimales

- **Dónde:** `src/markets/byte/partner-client.ts`, `marketSchema`: `weightNow:amount.nullable().optional()`, donde `amount` exige un entero no negativo.
- **Qué responde Byte** (`GET /api/partner/markets/pm_8311384cde`, el mismo cuerpo que devuelve la creación): `"weightNow":0.811985`.
- **Efecto:** `parseMarket` falla, `create()` lanza `ByteError('ambiguous', …, 'Byte returned an unverifiable response…')`, y `lifecycle.create` registra `byte_create_ambiguous` y deja la firma `ambiguous:<requestId>`. Lo mismo pasa con cualquier lectura `market()`: ningún mercado Byte se puede crear ni leer.
- **Reproducción local:** el cuerpo real pasado por `BytePartnerClient.market()` da `Byte returned an unverifiable response`. El mismo cuerpo con `"weightNow":1` se parsea bien.
- **Además:** `bet-builder.ts:62` usa `weightNow` como `minWeight` (bigint) de `PlaceBetToken`. Al corregir el schema hay que decidir la escala: Byte informa una fracción (0.81), no unidades enteras.
- Lo dejo documentado y no lo corrijo acá.

## Mercado creado durante la prueba

| Plot `prediction` | `provider_id` | `provider_market_id` | Byte | Firma de `create` en `plot_chain_commands` |
| --- | --- | --- | --- | --- |
| `plot-cc2790f7e762df1985b1eddaeefcd08ed9b6263cd0b9da7087b602ac2dab8c2f` | `byte-usdc-devnet` | vacío | `pm_8311384cde`, cuenta `ASfz5fusLH4M8EMX1bByycUXUMkAuH5oUJUhvRiGfgxL`, tx de creación `46hyJiB8DYrTWYjaiFoXXY7hQDj7FxjTc5kYAgrBUeBFqCZDoxv6B3ahR1LijwpTrnauYFKrxMAR4MKHCJgoGJ2P`, 0 apuestas, cierre 01:16 UTC | `ambiguous:873069529562fb4fe0f961a7bf4da741` |

**Pendiente del operador:** la creación ambigua sigue abierta. `scripts/byte-ambiguous.ts associate … pm_8311384cde` también lee el mercado con el mismo parser, así que falla hasta que se corrija el schema. La otra opción es `absent` e invalidar `pm_8311384cde` en Byte, donde no tiene apuestas. No ejecuté ninguna de las dos: escriben en la base.

## Live suite

Comando: `live-browsers run -- npm run test:live -- byte-live` (streamer y viewer en los Chrome dedicados, sin cuenta `counter`).

| Test | Resultado | Detalle |
| --- | --- | --- |
| `byte market resolves and pays: …` | salteado | `Byte resolution skipped: sign in a second Plot viewer account to bet on No (PLOT_COUNTER_CDP, or the counter profile of npm run test:live:login)`. No hay cuenta `counter` con sesión |
| `byte market voids and refunds: …` | **fallado** | Paso `the market is linked to Byte`: `the Byte market must be linked to a pm_… (venue is null)`, por el bug de arriba |

Anotaciones de `test-results/plot-live.json`: `timing` = `streamer creates the market: 15920 ms`. No hay `byte-market`, `top-up` ni bounty: el test cortó antes.

Una primera corrida falló antes, en `streamer creates the market`: `getByLabel('Option 1')` encontraba también el radio `backed` del composer, que aparece con incentivos activos. Corregí el selector en `tests/live/session.ts` (`getByRole('textbox',{name:'Option 1'})`) en este mismo commit.

## Apuestas y bounties con wallets gestionadas

Ninguno: el test terminó antes de apostar. Sin firmas que reportar.

## Logs

- Worker: un `{"event":"byte_create_ambiguous","broadcaster":"238990532","prediction":"plot-cc2790f7…"}`.
- No aparece `byte_incentive_rejected`: no llegó a registrarse ningún bounty.

## Checklist (`docs/deployment/byte-usdc.md`)

- [x] Un mercado nuevo queda con `provider_id='byte-usdc-devnet'`, pero **sin** `pm_…`: falla por el bug.
- [x] Mercados PLOT: no quedó ninguno abierto. Todos están liquidados salvo `plot-c1cba09b…` (creado el 2026-12-02, sin liquidar desde antes de esta prueba).
- [ ] Recarga Crossmint a una wallet gestionada (`top-up`): no se llegó.
- [ ] `PlaceBetToken` desde Swig: no se llegó. **Swig sin probar.**
- [ ] Resolución, pago, anulación y devolución: no se llegó.
- [ ] Bounty desde una wallet gestionada y status de `/incentives`: no se llegó.

## Para retomar

1. Corregir el schema de `weightNow` (y su uso como `minWeight`) en una PR aparte, deployarla y resolver la ambigüedad de `plot-cc2790f7…`.
2. Iniciar sesión en el perfil `counter` con una segunda cuenta de viewer de Plot, con email: `PLOT_LIVE_LOGIN_ROLES=counter npm run test:live:login`.
3. Repetir los pasos 2 y 3 del despliegue y correr `live-browsers run -- npm run test:live -- byte-live`.
