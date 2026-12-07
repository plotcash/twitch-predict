# Live suite contra Chrome 158 (2026-12-07)

Antes: todas las corridas de `live-browsers run -- npm run test:live` fallan al conectarse, con streamer y viewer por igual.

    Error: browserType.connectOverCDP: Protocol error (Browser.setDownloadBehavior): Browser context management is not supported.
       at session.ts:38

Lo mismo pasa con Playwright 1.64.1, 1.65.2 y 1.66.0-alpha-2026-12-06. Por CDP directo contra Chrome/158.0.8127.108:

    Browser.setDownloadBehavior {"behavior":"default"} -> error -32000 "Browser context management is not supported."
    Target.createBrowserContext {}                     -> ok

Después, con `tests/live/cdp-shim.ts`: el suite se conecta a los dos navegadores, el streamer crea el mercado "Live byte 2026-12-07T01:32:05 resolve" y la corrida avanza hasta `the market is linked to Byte`. Ahí falla por un bug de prod aparte: Byte rechaza el `incentiveWallet` de Crossmint (#146).
