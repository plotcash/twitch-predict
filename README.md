# Plot

Plot convierte las predicciones de Twitch en una experiencia para la comunidad del stream. Los espectadores descubren un canal, participan en sus mercados y consultan sus posiciones desde el teléfono. Los streamers pueden compartir un enlace o QR y mostrar un overlay en OBS.

- App: [plot.cash](https://plot.cash/app)
- Código: [github.com/plotcash/twitch-predict](https://github.com/plotcash/twitch-predict)
- Canal: `/s/twitch/:login`; enlace y QR: `/join/twitch/:login`; overlay: `/overlay/twitch/:login`.

## CoinGecko hackathon: the trading streamer

> Submission for **Long Tail: Consumer Apps with CoinGecko Data** (Superteam Earn, Solana). Live preview (Solana devnet, sample PLOT, no real money): **https://ovh-agents.tailfb789f.ts.net:8443/app?channel=ramitapai#markets**

**What it is.** When a streamer charts a coin live on Twitch, most viewers do not know what they are looking at. The trading streamer turns that chart into something a newcomer can read and play with from their phone: a plain-language card that explains what the streamer is watching, short yes/no prediction markets on the price ("Will SOL close above its 15:20 UTC price at 15:35 UTC?") paid in PLOT on Solana devnet, and a resolution that shows both prices, their source and the viewer's net result. It also adds a `!coin` chat command and an OBS ticker.

**Built since December 1.** Plot (Twitch predictions with PLOT on Solana) existed before; the trading streamer is a new, separate feature built for this hackathon on the [`coingecko`](https://github.com/plotcash/twitch-predict/tree/coingecko) branch, behind `PLOT_TRADING_ENABLED` (off by default, so plot.cash does not run it). It covers the CoinGecko client (#179), trading channels and asset search (#181), automatic markets with verifiable resolution (#182), the viewer context card (#183), market and resolution cards (#184), the chat bot and overlay ticker (#185) and the preview environment (#180).

| What they're watching | A market and its odds | Resolution and your result | OBS ticker |
| --- | --- | --- | --- |
| ![Context card at 360 px](docs/hackathon/img/context-360.png) | ![Open market at 360 px](docs/hackathon/img/market-360.png) | ![Resolution at 360 px](docs/hackathon/img/resolution-360.png) | ![Overlay ticker at 360 px](docs/hackathon/img/overlay-360.png) |

Screenshots use sample data (recorded CoinGecko fixtures); nothing is sent on-chain. The numbers on the resolution and receipt screens follow the program's own rule: `payout = stake × (gross − fees) / winning stake`, rounded down. With a 500 PLOT pool, 2% to the treasury and 2% to the streamer, and 200 PLOT on the winning side, a 100 PLOT bet returns 240 PLOT (net +140).

### How CoinGecko API is used

CoinGecko is the product's only price source: the price of the asset a streamer watches, the sparkline, the changes, the pool statistics and both prices that decide a market come from CoinGecko, and every market threshold is derived from its history. Balances, stakes, the odds on a card, fees and payouts are PLOT's own on-chain numbers, not CoinGecko data. The client is [`src/coingecko/client.ts`](src/coingecko/client.ts) (schema validation, 30 s cache, request de-duplication, per-minute rate limit, `Retry-After` backoff, and the key kept out of logs and evidence).

| Feature | What CoinGecko data does | Endpoints |
| --- | --- | --- |
| Asset search (streamer, operator and `!coin`) | Finds a coin or a Solana token by symbol, name, CoinGecko id or mint, ranks candidates by market cap and refuses tokens with no safe pool to price them | `/search`, `/coins/markets`, `/onchain/search/pools?network=solana`, `/onchain/networks/solana/tokens/{mint}`, `/onchain/networks/solana/tokens/{mint}/pools` |
| "What they're watching" card | Price, 1 h and 24 h change, 24 h sparkline, how easy it is to trade, size; for Solana tokens also pool liquidity, buy/sell pressure and safety checks (GeckoTerminal score, mint and freeze authority, holder concentration), in plain words | Coins: `/coins/markets`, `/coins/{id}/market_chart/range`. Tokens: `/onchain/networks/solana/tokens/{mint}`, `…/tokens/{mint}/pools`, `…/tokens/{mint}/info`, `/onchain/networks/solana/pools/{pool}`, `…/pools/{pool}/ohlcv/minute?aggregate=5` |
| Opening markets | Direction, movement and momentum markets. Two different numbers, and they should not be confused. (a) The **market's threshold**: a movement market is set at the median absolute price change across historical windows of **that market's own configured length (15, 30 or 60 minutes)**, so it sits near 50/50 for its window; momentum markets fire when the last 5-minute change is more than a multiple (3 by default) of the average 5-minute change over the whole series fetched for the market (about the last 24 h), or, for Solana tokens, when the last 5-minute pool volume is more than that multiple of its average over the same series. (b) The **card's history line**: a fixed 15-minute window over the last 24 h, absolute moves only, which picks the threshold closest to happening in half the windows ("In the last 24 h, SOL moved more than 0.25% in 15 min in N of every 10 windows. Past data, not advice."). That line describes the asset, not the chance of winning a particular market: it ignores direction, and its 15-minute window is independent of the market's length. | `/coins/{id}/market_chart/range` (5-minute points), `/onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5`; tokens re-check their pool with `…/tokens/{mint}` and `…/tokens/{mint}/pools` |
| Resolution | Reads the start and end price by exact timestamp from the historical series after the window closes (never the "current" price, so stream delay gives no edge), stores the request and points as evidence, and cancels with a refund when a point is still missing 30 minutes after the window | `/coins/{id}/market_chart/range`, `/onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1&before_timestamp=…` |
| Chat bot and OBS ticker | `!coin` answers the current price and 24 h change, credited to its source; a market announcement quotes the current price once and links to the market; a result quotes both prices that decided it; a cancellation says every bet is refunded, without prices. The overlay shows symbol, price, 24 h change and the active market | Same context data as the card (`/coins/markets`, `/coins/{id}/market_chart/range` or the on-chain endpoints) |

A resolution leaves a public receipt: `GET /api/plot/v1/markets` exposes `trading.evidence` with the endpoint, the parameters, the plan that answered (`public`, `demo` or `pro`), the exact URL that was requested and the two points with their timestamps. No key is in it. Anyone with their own key, or with the keyless public plan, can send that endpoint and parameters again and read the same two points, and the resolution card links to the series. Details: [docs/hackathon/trading-markets.md](docs/hackathon/trading-markets.md).

**Attribution.** Every screen that shows CoinGecko data says so next to the data, following the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide): "Data provided by CoinGecko" on the context card and the streamer's trading settings, "Price data provided by CoinGecko" on market and resolution cards, and "On-chain data provided by GeckoTerminal" wherever pool data is shown, each linking to coingecko.com or geckoterminal.com. The OBS ticker prints "Price data by CoinGecko" (plus "· GeckoTerminal" for tokens); the chat bot credits the source of every quote ("SOL $59.55 (−0.50% 24h) via CoinGecko") and its market results end with "Data: CoinGecko." This project is not affiliated with or endorsed by CoinGecko.

### How Solana is used

- **PLOT program on devnet** ([`programs/plot/`](programs/plot/)): the preview runs its own deployment with its own program id, mint (a non-transferable Token-2022 token) and authorities. Markets, positions, settlement and payouts are on-chain.
- **Wallets:** Phantom (deep link on mobile) or, where configured, a Crossmint smart wallet signed in with Google or email; viewers buy PLOT packs with devnet SOL.
- **Bets and payouts:** a bet is a transaction to the PLOT program; when a trading market resolves, the existing workers settle it on-chain and pay the winners. A canceled market refunds every bet.
- **Solana tokens via GeckoTerminal:** a streamer can watch any Solana token by mint. Plot prices it from a reference pool only if a second active pool (another DEX or quote token) agrees within 1%, and resolves it from that pool's 1-minute candles.

### Run it

**1. The live preview.** On a phone, open **https://ovh-agents.tailfb789f.ts.net:8443/app?channel=ramitapai#markets**: the channel link is what mounts a channel's card and markets. It serves the head of the `coingecko` branch with `PLOT_TRADING_ENABLED=true` on Solana devnet. The app asks you to sign in with Phantom (devnet) before it shows markets, the "What they're watching" card or your bets; a wallet is also what makes a bet possible. Without a wallet you can still read everything the server publishes without a session: `GET /api/trading/ramitapai/context` (the card's data), `GET /api/plot/v1/markets` (markets, results and their evidence) and `GET /api/plot/v1/config` (whether trading is on and on which network).

**2. The trading flow with recorded data (no keys, no network).** Needs Node.js 22+ and PostgreSQL binaries (`initdb`) on the `PATH`:

```sh
git clone -b coingecko https://github.com/plotcash/twitch-predict.git && cd twitch-predict
npm ci && npm run build
npx playwright install chromium
bash scripts/with-postgres.sh npx playwright test tests/trading-*.e2e.ts tests/coingecko-client.e2e.ts
bash scripts/with-postgres.sh npx tsx --test tests/coingecko-client.test.ts tests/trading-*.test.ts
```

The E2E tests start the real app against a disposable database and a CoinGecko stub that answers from [`tests/fixtures/coingecko/`](tests/fixtures/coingecko/), and save 360 px and 320 px screenshots under `test-results/`.

**3. Your own instance with live CoinGecko data.** Copy [`.env.example`](.env.example) to `.env` (it has no real keys) and set:

```sh
PLOT_TRADING_ENABLED=true
COINGECKO_API_PLAN=public   # or demo / pro
COINGECKO_API_KEY=          # required for demo and pro, ignored by public
PLOT_LOL_OPERATOR_PASSWORD= # signs in to /operador/trading, where trading channels are registered
```

| `COINGECKO_API_PLAN` | Key | Base URL | Notes |
| --- | --- | --- | --- |
| `demo` | Demo key in `COINGECKO_API_KEY` (header `x-cg-demo-api-key`) | `https://api.coingecko.com/api/v3` | Free key from coingecko.com/en/api/pricing |
| `pro` | Paid key, including the hackathon Analyst key (header `x-cg-pro-api-key`) | `https://pro-api.coingecko.com/api/v3` | What the preview uses |
| `public` | none | `https://api.coingecko.com/api/v3`; on-chain calls go to `https://api.geckoterminal.com/api/v2` | Shared anonymous limit; defaults to 10 calls per minute |

With no key and no `public`, every CoinGecko call reports `not_configured`. `COINGECKO_RPM` caps calls per minute (default 30). Markets, bets and payouts also need PostgreSQL (`DATABASE_URL`), the API and worker processes and a PLOT deployment on devnet: follow the [on-chain guide](docs/plot-onchain-integration.md), or the [preview kit](docs/hackathon/preview.md) ([`deploy/preview/`](deploy/preview/)), which builds the same stack with Docker Compose. Keys live only in the server environment, never in the repo.

More: [automatic markets](docs/hackathon/trading-markets.md), [chat bot and overlay](docs/hackathon/chat-bot.md), [preview](docs/hackathon/preview.md), [demo video script](docs/hackathon/video-script.md).

## Cómo funciona

1. El espectador abre la app o el enlace de un streamer e inicia sesión con Phantom o con Google/email mediante Crossmint, cuando la integración está configurada.
2. Puede adquirir paquetes de PLOT con SOL desde Phantom o usar su wallet Crossmint para cargar USDC con tarjeta (checkout de Crossmint) y comprar puntos. La disponibilidad depende de la configuración y del proveedor.
3. Elige una opción y una cantidad de PLOT en un mercado abierto. Al resolverse, consulta el resultado y, si corresponde, reclama el cobro.
4. El streamer conecta Twitch para gestionar sus predicciones; Plot puede reflejar su ciclo de vida y ofrecer un overlay para la transmisión.

La integración on-chain de PLOT utiliza Solana **devnet** y un token Token-2022 no transferible. Los saldos y las transacciones de prueba no representan dinero real. El checkout de Crossmint configurado es staging; no se debe presentar como un pago fiat real. El retiro fiat para streamers es una posibilidad explorada, no una función terminada. Hay además un ledger de puntos anterior y un modo Byte separado: no son el mismo saldo que el PLOT on-chain.

## Componentes

| Componente | Ubicación | Función |
| --- | --- | --- |
| Web y UI compartida | `public/`, `src/ui/` | App móvil web, páginas de canal y overlay. |
| API y worker cloud | `src/cloud/` | Persistencia PostgreSQL, integración Twitch y coordinación de operaciones. |
| Programa Solana | `programs/plot/` | Emisión de PLOT, mercados, posiciones y liquidación. |

## Integración con Crossmint

**Crossmint reemplaza a Pollar en la app web de Plot.** El usuario entra con Google o email y obtiene una smart wallet Solana de Crossmint en devnet. El servidor valida el JWT de Crossmint y resuelve la wallet con ese mismo token, sin firmas de desafío. Las predicciones, los cobros y las compras con USDC se ejecutan desde la smart wallet (Swig): Crossmint paga la comisión y el servidor verifica la transacción finalizada antes de acreditar o confirmar. La carga con tarjeta usa el checkout embebido de Crossmint.

El pago fiat real, mainnet y el retiro fiat para streamers no están implementados como flujo de producción. La [guía de Crossmint](docs/crossmint-integration.md) describe componentes, configuración, lo verificado y lo pendiente. El [registro histórico de Pollar](docs/pollar-fiat-ramps-plan.md) conserva decisiones de etapas anteriores.

## Desarrollo local

Requisitos: Node.js 22 o posterior, npm y [Portless](https://github.com/vercel-labs/portless). Desde la raíz:

```sh
npm ci
npm run build
npm run dev
```

Abrí la URL que imprime Portless. La portada está en `/` y la app en `/app`. La configuración de muestra está en [`.env.example`](.env.example); no contiene todo lo necesario para habilitar el stack cloud y on-chain.

Para habilitar Crossmint se necesitan `CROSSMINT_CLIENT_API_KEY` y `CROSSMINT_SERVER_API_KEY` (staging, mismo proyecto) y autorizar los orígenes en la key cliente. Las compras on-chain requieren además una configuración de devnet, PostgreSQL y claves de servidor. Consultá la [guía de integración on-chain](docs/plot-onchain-integration.md) y la [guía de Crossmint](docs/crossmint-integration.md). Las claves privadas y credenciales deben inyectarse mediante `vault-env` o el gestor de secretos del entorno, sin versionarlas.

El [modo Byte](BYTE_MARKETS.md) usa mercados en USDC devnet sobre el programa de Byte y administra su propia liquidación. Para iniciarlo en desarrollo se usa `npm run dev:byte` y su configuración específica. La [guía de financiación del ledger anterior](docs/points-funding.md) describe sus compras y retiros; no debe confundirse con el checkout PLOT on-chain.

## Habilitar cuentas de streamer

El equipo administra el permiso en `plot_private.account_roles` con el namespace de la app y el ID de la cuenta de Plot. La cuenta debe vincular Twitch para administrar su canal. Las cuentas existentes y nuevas requieren una habilitación explícita, incluidas las que usaron el botón anterior.

```sql
INSERT INTO plot_private.account_roles (namespace, account_id, is_streamer)
VALUES ('<namespace>', '<id de la cuenta de Plot>', true)
ON CONFLICT (namespace, account_id) DO UPDATE SET is_streamer = EXCLUDED.is_streamer;
```

Para revocar el permiso, usá `false` en la misma consulta. En el servidor local sin PostgreSQL, con el proceso detenido, el operador puede cambiar el campo `isStreamer` de la cuenta en `points.json` y volver a iniciar la app.

## Validación

```sh
npm run check
npx playwright install chromium
npm run test:e2e
```

`check` ejecuta typecheck, lint, pruebas y build. La suite Playwright usa un servidor de prueba aislado; algunas pruebas requieren dependencias o configuración adicionales. Una prueba simulada, una prueba local y una transacción real en devnet son evidencias diferentes. Para reproducir la integración completa con PostgreSQL y un validador Solana, seguí la [guía on-chain](docs/plot-onchain-integration.md). Sus recibos y limitaciones reflejan el momento en que se ejecutaron, no garantizan el estado actual del despliegue.

La extensión de Chrome se retiró; usá la app web en `/app`.

## Más documentación

- [Revisión de calidad del 29 de noviembre](docs/quality-review-20261129.md): hallazgos y resultados de pruebas.
- [Historial](docs/history/) y [despliegues](docs/deployment/): registros y recibos anteriores.
