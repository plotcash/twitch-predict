> **Histórico.** Pollar fue reemplazado por Crossmint; ver [la guía de Crossmint](crossmint-integration.md). Este documento se conserva como registro.

> Registro histórico de planificación y pruebas. Algunas secciones describen propuestas o estados anteriores; para el código integrado y sus límites actuales, consultá [Integración de Pollar](pollar-integration.md).

# Plan: Pollar para comprar PLOT con FIAT y cobrar en FIAT

Base verificada: `main` en `62448b3` (incluye PR #64, PLOT on-chain + compras SOL en devnet). Pollar es **Pollar.xyz** (docs.pollar.xyz), no Polar.sh.

## Decisión corta (corregida tras re-leer docs)

| Pedido | Entra | Por qué |
| --- | --- | --- |
| Crear wallet Solana sin que el user instale Phantom | **Sí** | Login Google/email de Pollar crea una wallet Solana (managed en Test; Turnkey co-signed/self-custody en Live). `createWallet()` / at-login. Ver [Wallet Creation](https://docs.pollar.xyz/docs/core-concepts/wallet-creation). |
| Recibir USDC del on-ramp en esa wallet | **Sí** | El ramp deposita en la wallet Pollar del user. No hace falta Phantom ni `EXTERNAL`. |
| Apostar / claim PLOT desde esa wallet | **Sí (con trabajo)** | Pollar tiene `pollar.solana.callProgram()` pensado para apps Anchor: allowlist del program Plot + ixs (`place_prediction`, `claim`, …) en Dashboard → Solana programs. Fee/rent pueden ir sponsored. **Sólo existe en `@pollar/core@0.12.1-rc.32` (`next`), no en `latest` 0.12.0, y no está en el build React Native.** |
| Reemplazar SIWS/Phantom como *identidad* de Plot sin cambios | **No todavía** | El Server API no verifica sesión de usuario final (secret key = app). No hay API documentada para que una wallet managed firme un challenge SIWS arbitrario. Meter login Pollar como auth de Plot implica un puente de identidad nuevo (más grande que ramps). |
| Comprar PLOT con FIAT vía USDC | **Sí** | On-ramp → USDC → pago a treasury → `credit_points` (o path sponsor). |
| Streamer cobra en FIAT | **Sí, fase 3** | Off-ramp USDC→banco. Antes: burn/canje PLOT → USDC (PLOT es NonTransferable). |

### Camino elegido: **B — SDK Pollar**

User entra con Google/email vía `@pollar/react` / `@pollar/core` → Pollar crea la Solana wallet → on-ramp FIAT→USDC en esa wallet → `sendPayment` / pago a treasury → `credit_points` → apuestas/claim con `pollar.solana.callProgram()` (program Plot allowlisteado). **No hace falta Phantom.**

Camino A (Phantom EXTERNAL) queda como fallback si el puente de auth o `callProgram` bloquean el spike; no es el target.

### Revisión del SDK (verificado en `node_modules`, no sólo docs)

- `@pollar/core@0.12.0` (npm `latest`) **no tiene** `solana.callProgram` ni `signSolanaTransaction` para wallets managed. `signSolanaTransaction` existe pero exige `_walletAdapter`: sólo wallets externas (Phantom, Solflare, Backpack).
- `@pollar/core@0.12.1-rc.32` (npm `next`) **sí** tiene `client.solana.callProgram()` y `simulateProgramCall()`. Tipos: "Pollar signs and sends it for a custodial wallet". Es la única vía para que una wallet creada por Pollar firme nuestro Anchor program. Dependencia de un **prerelease**: pinear versión y tratar el riesgo como real.
- El build **React Native** (`index.rn.d.ts`) no expone `callProgram`. En mobile seguimos con MWA + wallet self-custody.
- `sendPayment({chain:'SOLANA'})` funciona para managed y external; sirve para pagar a la tesorería con USDC.
- Pollar no verifica sesiones de usuario final y no firma mensajes SIWS con wallets managed. El "login Pollar" como identidad de Plot necesita un **handshake propio**: nonce del server → `callProgram` de una instrucción `plot::login` (o memo equivalente allowlisteado) → el server lee la tx finalizada y emite sesión. Es trabajo real en `src/auth.ts` + programa.
- Consecuencia: la wallet del on-ramp **puede** ser la de Pollar (lo que pediste), pero la apuesta necesita `callProgram` y la sesión necesita el handshake. Nada de esto sale gratis.

## Qué es Pollar en modo Test

- **Test mode = Solana devnet** (no testnet). La red sigue al entorno de la app, nunca a un parámetro del request.
- USDC de devnet es el de Circle: mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (ya usado en `src/funding-model.ts:17`).
- Ramps en Test: proveedor **Pollar Sandbox**, sin KYC, transferencia bancaria simulada, ARS/PEN/COP/USD.
  - Compra: 1–5 USD por orden (ARS 1450–7250), fee 0.10 USD + 1%, tope **20 USDC/día por wallet**.
  - Venta: fee 2%, tope mucho más alto.
  - Se puede fondear devnet USDC también por faucet de Circle o sozu.capital.
- Wallets: en Test las administra Pollar (custodia). En Live son Turnkey co-signed/self-custody.
  - **Camino A:** enlazar Phantom como `EXTERNAL` (`PUT /v3/ramps/customers/wallets/SOLANA`).
  - **Camino B:** el user hace `login()` en el SDK Pollar y usa la wallet que Pollar crea; ramps y `callProgram` van ahí.
- `Pollar Pay` (cobro merchant) está *upcoming*: no sirve para cobrar; las órdenes las seguimos manejando nosotros, como hoy.

## Qué cambia (y qué no)

### No cambia
- Programa Anchor `plot`, mint Token-2022, `credit_points`, mercados, resolución, sponsor (salvo la instrucción nueva `login` si se elige el handshake).
- La máquina de estados de órdenes de compra (`plot_payment_orders`, idempotencia, reconcile). Se reusa.
- El flujo SOL actual (`src/plot/sol-purchase.ts`, `src/cloud/plot/sol-payment.ts`) queda como está.
- Camino A: `src/auth.ts` también queda intacto. Camino B: `src/auth.ts` cambia (handshake de sesión).

### Fase 1 — Comprar PLOT con USDC devnet
| Cambio | Archivos | Tamaño |
| --- | --- | --- |
| Provider SPL: prepara tx `createAta?` + `transferChecked` + memo `plot-order:<id>`, y confirma leyendo la tx finalizada (mint, destino, monto, memo) | `src/cloud/plot/spl-payment.ts` (nuevo, espejo de `sol-payment.ts`; reusa helpers de `src/funding-transfer.ts`) | ~140 LOC |
| Tabla de pagos USDC (recipient, mint, units, decimals, expiry) | `migrations/006-plot-usdc-payments.sql` | ~10 |
| `prepare` acepta `method: 'sol'|'usdc'`; `/packages` devuelve `lamports` y `usdcUnits`; `confirm` elige provider | `src/cloud/plot/router.ts`, `src/cloud/plot/runtime.ts` | ~40 |
| Cliente: generalizar `SolPurchaseClient` a método por orden y validar la tx según método (hoy hardcodea `SystemProgram.transfer` + 2 instrucciones) | `src/plot/sol-purchase.ts` → `purchase.ts` | ~150 |
| UI: selector SOL/USDC en la hoja de compra + aviso de saldo USDC | `src/ui/plot-phone-app.tsx` | ~80 |
| Tests: quote alterada, mint equivocado, monto distinto, memo ausente, idempotencia, finalización | `tests/plot-usdc-*.test.ts` | ~5 tests |

### Fase 2 — Cargar USDC con pesos (on-ramp)
Server-side, con secret key (nunca en el cliente):

| Paso | Endpoint Pollar | Dónde |
| --- | --- | --- |
| Enlazar Phantom como wallet externa (idempotente) | `PUT /v3/ramps/customers/wallets/SOLANA` | `src/cloud/plot/ramps.ts` (nuevo) |
| Cotizar ARS→USDC Solana | `POST /v3/ramps/quotes` | idem |
| Crear orden | `POST /v3/ramps/orders` | idem |
| Seguir orden y devolver `pendingAction` (link del ticket sandbox) | `GET /v3/ramps/orders/{id}` | idem |
| Proxy autenticado para el cliente | `/api/plot/v1/funding/ramp/{quote,order,order/:id}` | `router.ts` |

- `x-pollar-external-user-id` = hash estable de nuestra cuenta (`plot:` + id), nunca datos personales. Nuestro backend ya autenticó al usuario por SIWS, así que el id no es falsificable.
- Env nuevos: `POLLAR_SECRET_KEY` (vault), `POLLAR_TEST_MODE=true`, `PLOT_USDC_RECIPIENT`, `PLOT_USDC_PRICE_600_UNITS`, `PLOT_USDC_PRICE_400_UNITS`.
- UI: modal "Cargar con pesos" → monto ARS → orden → abrir ticket del sandbox → "Simular transferencia" → poll hasta `completed` → el saldo USDC aparece en Phantom.
- Tamaño estimado: ~180 LOC server + ~120 LOC UI + 6 tests con `fetch` mockeado.

### Fase 3 — Streamer cobra en FIAT (off-ramp)
1. El payout del streamer sale de tesorería en **USDC** a su Phantom (transfer SPL, mismo helper que fase 1).
2. Si quiere FIAT: `PUT customers/wallets/SOLANA` (su Phantom) + `POST /v3/ramps/quotes` OFF RAMP USDC→ARS + orden; la pata de firma la firma Phantom.
3. En Test el banco es simulado. En Live requiere KYC y aprobación de Pollar; no entra en este plan.

## Fuera de alcance del MVP camino A
- Reemplazar SIWS por sesión Pollar sin un diseño de puente de identidad.
- Pollar Pay, swaps (no hay liquidez devnet), bridge CCTP (Test no tiene bridges), tarjetas, earn.
- Mainnet, KYC real, montos reales.

## Camino B (si se elige): delta extra vs A
- Integrar `@pollar/react` / login social en web + mobile.
- Allowlist program Plot (`place_prediction`, `claim`, …) + spend limits PLOT/USDC.
- Adaptar intents/sponsor: hoy asumen firma Phantom; pasar por `callProgram` (Pollar setea fee payer; compatible con `SOLANA_FEE_PAYER` si el program usa payer separado).
- Puente auth: opciones a spikear — (1) cuenta Plot keyed por pubkey Pollar tras login Pollar verificado en cliente + binding one-time; (2) pedir a Pollar si managed puede firmar mensaje SIWS; (3) dual-login temporal. **Esto sí toca `src/auth.ts`.**

## Orden de trabajo (camino B)

| # | Entrega | Criterio de aceptación |
| --- | --- | --- |
| 0 | Cuenta Pollar + spike | App Test mode, Solana enabled, GAS wallet, publishable + secret en vault. |
| 1 | Spike SDK | Login Google/email → wallet Solana aparece; on-ramp sandbox ARS→USDC acredita en **esa** wallet (no Phantom). |
| 2 | Puente auth Plot↔Pollar | Tras login Pollar, Plot tiene sesión atada a la pubkey Solana de esa wallet (spike del mecanismo). |
| 3 | Allowlist + callProgram | `place_prediction` / `claim` (y ixs necesarias) vía `pollar.solana.callProgram` con fee sponsored. |
| 4 | Compra PLOT con USDC | USDC en wallet Pollar → pago a treasury → `credit_points`. |
| 5 | On-ramp en la app | UI: cargar con pesos → USDC → comprar PLOT → apostar, todo con SDK Pollar. |
| 6 | Payout streamer | Canje PLOT→USDC + off-ramp opcional a FIAT simulado. |

## Riesgos
- **Límite 20 USDC/día por wallet** y **1–5 USD por orden**: los paquetes tienen que quedar dentro de ese rango en Test. Precio por env, no hardcodeado.
- El sandbox puede quedarse sin liquidez (`NO_LIQUIDITY`): la UI tiene que mostrar reintento, no fallar en silencio.
- Agregar un segundo provider toca el validador de cotización del cliente: si se relaja de más, se abre la puerta a firmar otra tx. El servidor igual verifica antes de acreditar; el validador del cliente se mantiene estricto por método.
- Nada de esto acredita fondos reales: Test mode es dinero simulado.

## Credenciales (Test)
- Vault: `POLLAR_PUBLISHABLE_KEY`, `POLLAR_SECRET_KEY`, `POLLAR_PAT` (+ `.env` local gitignored).
- App: **Plot Test** `cmx13mq1x000e0irrvd2bgqdz` (testnet).

## Hecho vía MCP Gateway (2026-11-29)
- Chains: `SOLANA` (Stellar deshabilitado el 2026-11-29: no lo usamos)
- Domains + OAuth redirect URIs (localhost / Portless / demo.pollar.xyz)
- USDC mint `4zMMC…ncDU` enabled + `sponsor_transfer`
- `funding_starting_balance_sol` = `0.05`
- Provider **Pollar Sandbox Solana** (`cmwy5nwfc…`) enabled; 8 corredores AR/PE/CO/US ON+OFF enabled
- `check_application_readiness` → **ready: true**

## Spike path B — resultado (2026-11-29)

Corrido contra `https://sdk.api.pollar.xyz` en Test mode con el SDK `0.12.1-rc.32`.

| Paso | Resultado |
| --- | --- |
| Login Google con `openLoginModal()` | OK, sesión `verified`, sin Phantom |
| Wallet Solana creada por Pollar | `GMkeLYnFUYtYSxFrVnWNobuKPvYPLF346K1fqxd7V2bC`, `custody: internal`, SOL 0.05 de starting balance |
| `quoteRamp` ARS 3000 → USDC | OK: 1.948275 USDC, leg `PROVIDER_ONRAMP` a la wallet `INTERNAL` (signs: false) |
| `createRampOrder` + sandbox | Orden `cmx15rc1g00gz0iqezzjb7o5l`, ticket `sandbox-anchor.pollar.xyz`, "Simulate transfer" |
| Entrega on-chain | **Completada**: USDC 1.948275 en la wallet managed. Tx [`3hfMCM…TZYZ`](https://explorer.solana.com/tx/3hfMCMEHXVWdC1WLCnXm4ZwAX9obKivczJh5GuTxXRiPURtXE8CDXTEPqcqHXFpTKe93yD5djWcCoeMs9tcCTZYZ?cluster=devnet) |
| `simulateProgramCall(place_prediction)` | La política **acepta** el program y la instrucción: no devuelve `SOLANA_PROGRAM_NOT_ALLOWED`. Falla en simulación con `AccountNotInitialized` en `source` porque la wallet todavía no tiene ATA de PLOT. |

### `callProgram` firmado por la wallet managed — PROBADO

Segunda policy para el Memo program (`MemoSq4g…fcHr`, discriminador/prefijo `504c4f54` = `PLOT`), creada `ACTIVE` (`cmx16oxbp002w0ipeupygypws`).

- `simulateProgramCall`: OK, `feePayer` = gas wallet de Pollar, `sponsored: true`, `walletChanges: []`.
- `callProgram`: `{status:'success'}` → tx [`3wi41z…3SKt`](https://explorer.solana.com/tx/3wi41zmXLRbsYvq8K5bnxLADTJ4oj8HzY4t1NjYkgJW34SSSSE8zaX38qmgCmaYGG1NYskhTvd4XM2T6uLJi3SKt?cluster=devnet).
- On-chain: signers `3Ge1hb…` (gas, paga el fee de 12000 lamports) y `GMke…` (managed), memo `PLOT:spike-7f3a19`, `err: null`.

**Consecuencia para login:** el handshake no necesita una instrucción nueva en el programa. Alcanza con el **Memo program**: el server emite un nonce, el cliente hace `callProgram` de un memo `PLOT:<nonce>` con la wallet managed, y el server verifica la tx finalizada (signer = wallet, memo = nonce, sin error) y emite su bearer. Cero redeploy, cero cambio de IDL.

### Handshake implementado (2026-11-29)

- Server: `POST /api/auth/pollar/challenge` (nonce + memo, TTL 5 min) y `POST /api/auth/pollar/verify` (nonce + firma) en `src/offchain-server.ts`, sobre `Auth.pollarChallenge` / `Auth.pollarAuthenticate` en `src/auth.ts`.
- Verificación on-chain en `src/pollar-memo.ts`: lee la tx con `getTransaction` (`commitment: confirmed`), exige `meta.err === null`, un único memo `PLOT:<nonce>` y **una sola wallet firmante** en él. Soporta mensajes legacy (`instructions`/`accounts`) y v0 (`compiledInstructions`/`accountKeyIndexes`).
- Nonce de un solo uso. Si la verificación falla (por ejemplo, la tx todavía no confirmó), el nonce se restaura para permitir el reintento; el cliente reintenta cada 2 s.
- Cliente: `src/plot/pollar-login.ts` (`pollarMemoLogin`) hace challenge → `callProgram(memo)` → verify y devuelve la misma sesión que SIWS. No importa `@pollar/core`: usa un tipo estructural.
- Config: `GET /api/pollar/config` devuelve publishable key + memo program; envs `POLLAR_PUBLISHABLE_KEY` y `SOLANA_RPC_URL`.

**E2E probado** contra un server local con la wallet managed real:
- challenge `PLOT:9da09175…` → memo tx [`3L378h…`](https://explorer.solana.com/tx/3L378hPm8aAiMmautvZ6GqxjdqTtM6N9j41xK4HxSUqkyNyYxZw5joZJ7krYBeuVPy4772ZTQaxnaJGd5zzWnfcB?cluster=devnet) → verify devolvió bearer y `account.wallet = GMke…`; `GET /api/points/me` con ese bearer respondió 200.
- 9 tests en `tests/auth-pollar.test.ts` (memo legacy/v0, nonce único, reintento, memo ajeno, expiración, export/import, sin verifier).
- Gotcha: la sesión del SDK de Pollar expira (`SDK_AUTH_TOKEN_EXPIRED`); hay que recargar/refrescar antes de firmar el memo.

### Botón en la UI (2026-11-29)

- `src/ui/pollar-login-button.tsx`: "Continuar con Google o email" con `PollarProvider`. Se muestra en las tres pantallas de login de `plot-phone-app.tsx` (Saldo, Perfil y Mercados). Si no hay sesión abre el modal; si hay sesión, corre el memo automáticamente.
- `PlotClientController.loginWithSession({wallet, token})` crea la sesión de lectura con el token del server. Si el refresh falla (por ejemplo, PLOT on-chain apagado), la sesión igual queda iniciada; no se revierte el login.
- La UI marca `readOnly: true` y deshabilita compra y apuestas con el aviso "Sesión de Pollar: comprar PLOT llega en el próximo paso". No hay botón muerto.
- CSP: la política por defecto (y `vercel.json`) ahora permite `sdk.api.pollar.xyz`, `hub.api.pollar.xyz`, `server.api.pollar.xyz`, `wss://sdk.api.pollar.xyz`, `accounts.google.com` y `*.pollar.xyz` en imágenes. Sin eso, `callProgram` falla con "Failed to fetch".
- Costo: el bundle de `plot-markets.js` pasó a ~1.6 MB. Si importa, el próximo paso es cargar Pollar con `import()` diferido y `splitting`.

**Probado en la UI real** (`/plot-markets.html`): sesión Pollar persistida → botón → Confirm del memo → `loginWithSession` → la app muestra `Sesión iniciada con Pollar` y la wallet `GMke…`. Con el cliente de Pollar la sesión deja de ser de sólo lectura: compra y apuesta quedan habilitadas.

Notas:
- Con `sign_confirmation: PROMPT` (config actual), `callProgram` abre un modal "Program call / Confirm". Se confirmó y recién ahí se envió. Para el flujo real hay que decidir `WINDOW` o `NONE`, o aceptar ese paso.
- El primer POST a `/solana/program-calls` devolvió 401 antes de confirmar; el reintento post-confirmación dio 200. No bloquear la UI en ese 401.

### Burn de PLOT desde la wallet managed — PROBADO

Las keys de devnet **no estaban en el repo, ni en `.env`, ni en el Secret Vault**: están en `~/.config/solana/plot-devnet/` (`payment.json`, `resolver.json`, `deployer.json`, `treasury.json`, `sponsor.json`, `mint.json`, `program.json`, `rpc-url`). `payment.json` = `3n2SF7…`, la payment authority del config. No hace falta crear un programa nuevo.

- `credit_points`: 600 PLOT a `GMke…` (crea el ATA con la payment authority como payer). Saldo verificado: 600.
- Mercado abierto creado con `create_market`: `EWDbt11944QuQNhkaHh2ceS5yWgv6UhyzfiKma7PPK19`. Ojo: el `operator` del programa es el **resolver** (`DKPk2t…`), no el deployer.
- `simulateProgramCall(place_prediction)`: OK, `walletChanges: [{SOL:-1117600}, {PLOT:-100}]`, fee payer Pollar, `sponsored: true`.
- `callProgram(place_prediction, option 0, amount 100, sequence 0)`: `success` → tx [`kUPk9h…VfLG`](https://explorer.solana.com/tx/kUPk9hNfenKB4sr1dWBGa4ZynMy64LBvZxvedxZweCQRqVaSe3pCHFYD3DN65f7RhPb1vEthgrLSgxoMGDkVfLG?cluster=devnet).
- On-chain: signers gas `3Ge1hb…` + managed `GMke…`, `err: null`, fee 12000 lamports pagado por Pollar, PLOT 600 → **500**, position `CesxgN…` creada (92 bytes), log `Instruction: Burn`.

Para que la simulación acepte el rent de la position, la policy del program Plot ahora tiene spend limit `PLOT 1.000.000` y `SOL 0.02`.

**Resultado**: el flujo completo funciona con wallet managed, sin Phantom: login social → on-ramp FIAT→USDC → compra de PLOT → apuesta con burn real.
- El "Program call" confirmado se puede ocultar con `update_sign_confirmation` si se quiere una experiencia sin fricción; hoy queda como fricción real de un tap.

Conclusión: **el user no necesita Phantom para entrar, recibir el USDC, comprar PLOT ni apostar**. El burn de PLOT con wallet managed quedó probado más arriba.

Notas operativas:
- Pollar valida `Origin` y `redirect_uri` contra listas separadas. Hubo que agregar `http://localhost:3210` a **ambas** (`update_application_domains`, `update_application_redirect_uris`).
- `getRampOrder` puede quedar en `awaiting_payment` con la orden ya completada; `listRampOrders({open:'true'})` devuelve vacío y el saldo es la fuente de verdad. No bloquear la UI en el estado de la orden: confirmar por balance/recibo.
- El intento de `callProgram` exige que la wallet tenga el ATA del mint; sin PLOT acreditado no se puede ejercitar el spend limit.

## Hecho vía dashboard + MCP (continuación)

- Allowlist del program Plot creada y `ACTIVE` (Server API, 2026-11-29): policy `cmx14wqpp001x0ipeqa26l3yp`, program `6sj6…xr3C`, ixs `4f2ec3c5325b58e5` (`place_prediction`) y `3ec6d6c1d59f6cd2` (`claim`), `sponsored: true`, spend limit mint PLOT `BTvd…QE` `maxPerTx: 1000000`, deploy slot pineado `526909206`.

- Login dashboard OTP OK (cuenta `ramirocarnicersouble8@gmail.com`).
- Billing **CREDITS**: Pollar paga fees/starting balance desde créditos (`gas: null` es esperado; no hace falta faucet Solana para GAS). Credits ~579.
- Sponsored fees Solana: SOL + USDC transfer ON (incluye external/cosigned).
- **Causa del `NO_ROUTE`:** los toggles Buy/Sell de *Countries and methods* estaban off (aunque `list_ramp_providers` ya marcaba corridors `enabled`). Al prender Buy (AR USDC Solana) → `GET /v3/ramps/routes` devolvió rutas y `POST /v3/ramps/quotes` cotizó.
- Quote verificado (Server API, header `x-pollar-api-key`): ARS 3000 BANK_TRANSFER → ~1.95 USDC Solana mint `4zMMC…`, `quoteId` emitido; wallet mode `EXTERNAL` en la pata (user de prueba con address linkeada).
- Auth Server API: usar `x-pollar-api-key: sec_testnet_…` (Bearer da `API_KEY_NOT_FOUND` en rutas de negocio).
- MCP Gateway vivo: `https://mcp.api.pollar.xyz/mcp` + `POLLAR_PAT`.

### Camino de acciones con Pollar (implementado 2026-11-29)

**Compra.** `sendPayment` de Pollar envía el pago desde la wallet managed; el server verifica la tx finalizada.
- SOL: se acepta una transferencia simple además del formato con memo. Se ignoran `ComputeBudget`, se exige una sola transferencia con `source/destination/lamports` exactos y una firma única por orden (sin memo no hay vínculo, así que el índice único evita reusar un pago en dos órdenes). El fee payer puede ser el gas wallet de Pollar; se valida que el `source` sea el firmante.
- USDC: `src/cloud/plot/usdc-payment.ts` verifica un único `transferChecked` (mint `4zMMC…`, `authority` = wallet, `source`/`destination` = ATAs derivadas, `amount` = unidades), permite `ComputeBudget` y la creación del ATA del destinatario, y aplica la misma unicidad por firma. Precios por env (`PLOT_USDC_PRICE_600_UNITS`, `PLOT_USDC_PRICE_400_UNITS`).
- Migración `008-plot-usdc-payments.sql`; el reconciler de crédito usa una `receipt_key` distinta por proveedor (`sol-devnet` / `usdc-devnet`).
- UI: `SolCheckoutPanel` muestra un botón por paquete y moneda (`600 PLOT · SOL`, `600 PLOT · USDC`) cuando `/packages` publica precios USDC y la sesión tiene cliente Pollar. El precio se muestra en USDC con 6 decimales.

**Apuesta y cobro.** `POST /api/plot/v1/pollar-intents` devuelve la *instrucción* (programId, cuentas, data) construida por el builder con `payer = owner`; el cliente la firma con `callProgram`; `POST /:id/submit {signature}` verifica la tx on-chain contra la instrucción guardada (programa, data, cuentas en orden, firmante = wallet, ventana de vigencia) y la marca confirmada. Migración `007-plot-managed-intents.sql`, router propio y builder `managed` (sin sponsor co-firmando). El sponsor no paga fee ni rent en este camino: los paga Pollar o la wallet, dentro del spend limit de la policy.

**Prompt de confirmación.** `PollarProvider` ahora vive en la raíz de `plot-market-entry.tsx`, no dentro del botón: si el provider se desmonta al navegar, el SDK responde `SDK_CONFIRMATION_UNAVAILABLE`. Se mantiene `sign_confirmation: PROMPT` (un tap por acción); `WINDOW`/`NONE` quedan como decisión de producto.

**Pruebas reales en devnet (no simuladas):**
- SOL: `sendPayment` 0.001 SOL de `GMke…` a la treasury, tx [`4i6kAi…`](https://explorer.solana.com/tx/4i6kAiEwRrdiSu8xDekziNPrfbkFtt2u8SdJEySwdiK1HwY5be5waayXgkevNM5PgYG9o3rFWe3S7Bz9x3ANAzax?cluster=devnet); `verifyFinalizedSolPayment` la acepta con `ComputeBudget` + fee payer gas.
- USDC: `sendPayment` 0.5 USDC, tx [`1eDux1…`](https://explorer.solana.com/tx/1eDux14GoHyNyU5wBfHLJYnxPd64pzKTQJ2uT78V3Rw22FAKM4DBBM2QReUahbLQ16kbNwgchv9nmu4XJEfdagj?cluster=devnet); `verifyFinalizedUsdcPayment` la acepta.
- Apuesta: `place_prediction` tx `kUPk9h…` verificada con `verifyManagedIntent`.
- 12 tests en `tests/plot-pollar-actions.test.ts` + los de auth/CSP.

**Pendiente de stack completo:** el E2E de compra/apuesta contra el server cloud (Postgres + `PLOT_ONCHAIN_ENABLED`) no se corrió acá; los verificadores sí se probaron contra txs reales de devnet.

## Bloqueo actual
- Términos **app-custody** en `DRAFT` (no aceptables) — no bloquea EXTERNAL ni INTERNAL/credits path; sí APP_CUSTODY en Live.
- `callProgram` sólo existe en `@pollar/core@0.12.1-rc.32` (`next`): pinear y aceptar el riesgo de prerelease. React Native no lo tiene.
- **Keys devnet**: viven en `~/.config/solana/plot-devnet/`, no en el repo ni en `.env`. El runtime las espera por env (`PLOT_PAYMENT_KEYPAIR`, `PLOT_RESOLVER_KEYPAIR`, `PLOT_SPONSOR_KEYPAIR`), así que hay que materializarlas al desplegar. No versionar.
- Orígenes/redirects del deploy Tailscale de Plot (`plot-dev…:8444`) todavía no están en las listas.

## Siguiente
1. Payout de streamer: USDC desde tesorería + off-ramp FIAT (fase 3); PLOT no se transfiere.
2. Agregar el origen del deploy Plot a allowed origins y redirect URIs.
3. Correr el E2E de acciones contra el stack cloud (Postgres + runtime devnet) y migrar `007`/`008`.
4. Code-split de Pollar si el bundle de 1.6 MB molesta.
