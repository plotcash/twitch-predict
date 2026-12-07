---
type: research-questions
task: issue-129-feed-mercados-lento
---

# Research questions

1. **Lectura pública de mercados (servidor).** ¿Cómo se arma hoy la respuesta de `GET /api/plot/v1/markets`, desde el router hasta cada campo? Query SQL (índices disponibles en `plot_private.plot_twitch_markets`, cuántos joins), la caché en memoria del router (clave, TTL, invalidación, comportamiento ante errores), y qué otros llamadores tiene `readMarkets` (worker de chat, overlay, tests). ¿Qué campos de la respuesta vienen de la base y cuáles de la red (Solana / Byte)?
2. **`marketView` del provider PLOT (Solana).** ¿Qué hace por mercado: queries a la base, lecturas RPC (método, commitment, cuántas cuentas), decodificación, qué devuelve cuando la cuenta no existe o el RPC falla? ¿Qué helpers de lectura por lote existen hoy en `src/cloud/plot/solana.ts` y quién los usa? ¿Cómo se representa en la cuenta on-chain el estado (open, closed, resolved, canceled, ¿liquidado?), y qué estados son terminales (la cuenta deja de cambiar)?
3. **`marketView` del provider Byte.** ¿Qué hace por mercado: lecturas de fila (`lifecycle.binding`, `lifecycle.read`), llamadas a la API de Byte, cachés (TTL, por mercado), estados posibles y cuáles son terminales? ¿Qué pasa si la API de Byte no responde?
4. **Estado de la red que el servidor ya conoce.** ¿Qué procesos de servidor (worker, reconcile, lifecycle de creación/cierre/resolución, webhooks) ya leen o escriben estado de mercados de la red, con qué frecuencia, y en qué tablas/columnas lo guardan (p. ej. `phase`, `winner`, columnas de chain status, pozos)? ¿Hay alguna tabla o columna con stakes/pozos ya persistidos? ¿Cómo corre el worker (proceso aparte, intervalos) y cómo se despliega respecto de la API (`deploy/`, `cloud/`)?
5. **Cliente y consumidores.** ¿Qué contrato parsea `src/plot/plot-read-client.ts` (schema, campos obligatorios/nullable)? ¿Cómo y cada cuánto lo consumen la app (`src/ui/plot-market-panel.tsx`), el overlay (`streamer-app.tsx`) y el worker de chat? ¿Cómo muestra la UI los mercados terminales (cancelados, resueltos) y el resultado de los mercados en los que el viewer participó (de dónde saca la participación: `/account`, posiciones)? ¿Cuánto historial muestra hoy?
6. **Base de datos y pool.** ¿Cómo se configura el pool (`src/cloud/database.ts`), cómo son las migraciones (`migrations/`, convención de nombres, cómo se aplican), y qué índices hay sobre `plot_twitch_markets`?
7. **Tests existentes.** ¿Qué tests unitarios y E2E cubren `readMarkets`, el router de mercados, los providers (`marketView`) y el feed? ¿Cómo se fakean el RPC de Solana y la API de Byte en tests y en E2E (servidor de E2E, fixtures, `scripts/with-postgres.sh`, `playwright.config.ts`)?
8. **Perfil en producción.** Medición externa (solo GET público, sin credenciales): TTFB de `https://plot.cash/api/plot/v1/markets` en varias muestras, tamaño del payload, cuántos mercados por `providerId`, `chainStatus` y `twitchStatus`, y cuántos llegan con datos de red en `null`.

## Key Context Pointers

- `src/markets/read.ts`, `src/cloud/provider-router.ts` (caché de mercados, ruta `/markets`)
- `src/markets/solana-provider.ts`, `src/cloud/plot/solana.ts`, `src/cloud/plot/runtime.ts`, `src/cloud/plot/reconcile.ts`
- `src/markets/byte-provider.ts`, `src/markets/byte/` (`lifecycle.ts`), `BYTE_MARKETS.md`
- `src/markets/provider.ts`, `src/markets/registry.ts`
- `src/cloud/worker.ts`, `src/cloud/database.ts`, `migrations/`
- `src/plot/plot-read-client.ts`, `src/ui/plot-market-panel.tsx`, `streamer-app.tsx`
- `tests/`, `playwright.config.ts`, `scripts/with-postgres.sh`
- `deploy/`, `cloud/`
