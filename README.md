# Plot

Plot convierte las predicciones de Twitch en una experiencia para la comunidad del stream. Los espectadores descubren un canal, participan en sus mercados y consultan sus posiciones desde el teléfono. Los streamers pueden compartir un enlace o QR y mostrar un overlay en OBS.

- App: [plot.cash](https://plot.cash/app)
- Código: [github.com/ram4-dev/twitch-predict](https://github.com/ram4-dev/twitch-predict)
- Canal: `/s/twitch/:login`; enlace y QR: `/join/twitch/:login`; overlay: `/overlay/twitch/:login`.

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

Abrí la URL que imprime Portless. La portada está en `/`, la app en `/app` y el recorrido con datos de ejemplo en `/mobile-preview.html`. Las pantallas de ejemplo no ejecutan transacciones. La configuración de muestra está en [`.env.example`](.env.example); no contiene todo lo necesario para habilitar el stack cloud y on-chain.

Para habilitar Crossmint se necesitan `CROSSMINT_CLIENT_API_KEY` y `CROSSMINT_SERVER_API_KEY` (staging, mismo proyecto) y autorizar los orígenes en la key cliente. Las compras on-chain requieren además una configuración de devnet, PostgreSQL y claves de servidor. Consultá la [guía de integración on-chain](docs/plot-onchain-integration.md) y la [guía de Crossmint](docs/crossmint-integration.md). Las claves privadas y credenciales deben inyectarse mediante `vault-env` o el gestor de secretos del entorno, sin versionarlas.

El [modo Byte](BYTE_MARKETS.md) usa mercados en SOL devnet y administra su propia liquidación. Para iniciarlo en desarrollo se usa `npm run dev:byte` y su configuración específica. La [guía de financiación del ledger anterior](docs/points-funding.md) describe sus compras y retiros; no debe confundirse con el checkout PLOT on-chain.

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
