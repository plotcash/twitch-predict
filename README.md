# Plot · Predicciones en vivo para Twitch

Plot es una app web móvil para participar en las predicciones de un stream. El espectador busca al streamer, abre el enlace del chat o escanea el QR de la transmisión. Puede consultar el mercado desde el navegador del teléfono.

## Durante el stream

- La página del canal vive en `/s/twitch/:login`. El enlace para compartir, `/join/twitch/:login`, abre el canal en el teléfono y muestra un QR en escritorio.
- El streamer puede usar `/overlay/twitch/:login` como fuente de navegador en OBS.

## Apuestas y saldo

La app web que abre por defecto en `/app` usa puntos de Plot. Cada apuesta, premio y cobro se registra en el saldo interno. Cuando la tesorería está habilitada, el usuario puede comprar o retirar puntos con transferencias en Solana desde `/app#balance`. Ver [compra y retiro de puntos](docs/points-funding.md).

## Integración opcional con Byte

El repositorio también incluye un modo de mercados en SOL de devnet, disponible en `/byte`. En ese modo Byte administra el pozo y la liquidación. Ver la [guía de Byte](BYTE_MARKETS.md).

## Desarrollo local

Con Node.js 22 o posterior, npm y Portless instalados, ejecutá:

```sh
npm ci
npm run build
npm run dev
```

Abrí la URL que imprime Portless. La portada está en `/`, la app en `/app` y el recorrido con datos de ejemplo en `/mobile-preview.html`. Para trabajar con Byte usá `npm run dev:byte` y la configuración de la guía de Byte. El panel de ese modo está en `/byte`.

## Android y Seeker

El cliente nativo de Expo está en `mobile/`. Integra Mobile Wallet Adapter y Seeker Connect. Los pasos para compilar el APK, configurar el gateway y distinguir las pruebas de emulador de las pruebas con dispositivo físico están en la [guía de Android](docs/mobile/implementation.md).

## Pruebas

```sh
npm run check
npx playwright install chromium firefox webkit
npm run test:e2e
```

Playwright inicia un servidor de pruebas aislado con Portless. El modo predeterminado usa Chromium. La suite incluye recorridos web y pruebas específicas de la extensión histórica. Para interpretar las firmas y confirmaciones de prueba, distinguí el RPC simulado de una transacción pública en devnet.

La [documentación histórica de la extensión](docs/legacy/browser-extension.md) conserva las instrucciones de instalación, operación local y publicación en Chrome Web Store. El historial de fases y recibos está en [docs/history/](docs/history/); los recibos de despliegue, en [docs/deployment/](docs/deployment/).
