# Plot

Plot convierte las predicciones de Twitch en una experiencia para la comunidad del stream. Los espectadores descubren un canal, participan en sus mercados y consultan sus posiciones desde el teléfono. Los streamers pueden compartir un enlace o QR y mostrar un overlay en OBS.

- App: [plot.cash](https://plot.cash/app)
- Código: [github.com/ram4-dev/twitch-predict](https://github.com/ram4-dev/twitch-predict)
- Canal: `/s/twitch/:login`; enlace y QR: `/join/twitch/:login`; overlay: `/overlay/twitch/:login`.

## Cómo funciona

1. El espectador abre la app o el enlace de un streamer e inicia sesión con Phantom o con Google/email mediante Pollar, cuando la integración está configurada.
2. Puede adquirir paquetes de PLOT con SOL desde Phantom o usar Pollar para cargar USDC mediante su rampa fiat y comprar puntos. La disponibilidad depende de la configuración y del proveedor.
3. Elige una opción y una cantidad de PLOT en un mercado abierto. Al resolverse, consulta el resultado y, si corresponde, reclama el cobro.
4. El streamer conecta Twitch para gestionar sus predicciones; Plot puede reflejar su ciclo de vida y ofrecer un overlay para la transmisión.

La integración on-chain de PLOT utiliza Solana **devnet** y un token Token-2022 no transferible. Los saldos y las transacciones de prueba no representan dinero real. La rampa de Pollar configurada para pruebas es un sandbox; no se debe presentar como un pago fiat real. El retiro fiat para streamers es una posibilidad explorada, no una función terminada. Hay además un ledger de puntos anterior y un modo Byte separado: no son el mismo saldo que el PLOT on-chain.

## Componentes

| Componente | Ubicación | Función |
| --- | --- | --- |
| Web y UI compartida | `public/`, `src/ui/` | App móvil web, páginas de canal y overlay. |
| API y worker cloud | `src/cloud/` | Persistencia PostgreSQL, integración Twitch y coordinación de operaciones. |
| Programa Solana | `programs/plot/` | Emisión de PLOT, mercados, posiciones y liquidación. |
| Cliente Android | `mobile/` | App Expo con Mobile Wallet Adapter y Seeker Connect. |
| Extensión histórica | `extension/` | Cliente de navegador y herramientas de publicación. |

La sesión de Pollar se vincula a Plot mediante un desafío y un memo firmado en Solana. Para compras y acciones de mercado, el servidor valida las transacciones y las intenciones contra los datos esperados. La configuración, la disponibilidad del RPC y los límites de patrocinio determinan qué operaciones se pueden ejecutar.

## Desarrollo local

Requisitos: Node.js 22 o posterior, npm y [Portless](https://github.com/vercel-labs/portless). Desde la raíz:

```sh
npm ci
npm run build
npm run dev
```

Abrí la URL que imprime Portless. La portada está en `/`, la app en `/app` y el recorrido con datos de ejemplo en `/mobile-preview.html`. Las pantallas de ejemplo no ejecutan transacciones. La configuración de muestra está en [`.env.example`](.env.example); no contiene todo lo necesario para habilitar el stack cloud y on-chain.

Para habilitar Pollar se necesita `POLLAR_PUBLISHABLE_KEY` y configurar los orígenes y redirecciones en el proveedor. Las compras on-chain requieren además una configuración de devnet, PostgreSQL y claves de servidor. Consultá la [guía de integración on-chain](docs/plot-onchain-integration.md) y el [plan y registro de pruebas de Pollar](docs/pollar-fiat-ramps-plan.md); este último contiene propuestas e hitos históricos, no una descripción normativa del estado actual. Las claves privadas y credenciales deben inyectarse mediante `vault-env` o el gestor de secretos del entorno, sin versionarlas.

El [modo Byte](BYTE_MARKETS.md) usa mercados en SOL devnet y administra su propia liquidación. Para iniciarlo en desarrollo se usa `npm run dev:byte` y su configuración específica. La [guía de financiación del ledger anterior](docs/points-funding.md) describe sus compras y retiros; no debe confundirse con el checkout PLOT on-chain.

## Validación

```sh
npm run check
npx playwright install chromium
npm run test:e2e
npm run check:mobile
```

`check` ejecuta typecheck, lint, pruebas y build. La suite Playwright usa un servidor de prueba aislado; algunas pruebas requieren dependencias o configuración adicionales. Una prueba simulada, una prueba local y una transacción real en devnet son evidencias diferentes. Para reproducir la integración completa con PostgreSQL y un validador Solana, seguí la [guía on-chain](docs/plot-onchain-integration.md). Sus recibos y limitaciones reflejan el momento en que se ejecutaron, no garantizan el estado actual del despliegue.

## Más documentación

- [Android y Seeker](docs/mobile/implementation.md): compilación, gateway y pruebas en emulador y dispositivo.
- [Extensión de navegador](docs/legacy/browser-extension.md): instalación, operación y publicación.
- [Historial](docs/history/) y [despliegues](docs/deployment/): registros y recibos anteriores.
