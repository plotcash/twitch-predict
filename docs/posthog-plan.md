# Plan: analítica de producto con PostHog

Estado: fases 1 y 2 implementadas, sin desplegar ni activar. Faltan la fase 0, la fase 3 y la salida a producción. Base: `main` en `ff7aab4` (4 de diciembre de 2026).

## Qué queremos responder

1. De quienes abren un link compartido de canal, ¿cuántos entran, compran PLOT y hacen su primera apuesta?
2. ¿En qué paso se caen: login, saldo, firma o confirmación en la red?
3. ¿Vuelven a apostar? ¿Los mercados pagan rápido y sin reintentos?
4. ¿Qué canales y qué tipo de mercado (streamer o LoL automático) generan apuestas?

Todo es devnet: los importes son PLOT de prueba y no se presentan como ingresos.

## Decisión: los eventos pasan por nuestra API, sin `posthog-js`

```text
navegador ── POST /api/events ──> plot-api ──┐
                                             ├── POST /batch/ ──> PostHog Cloud EU
hechos verificados (apuesta, compra) ────────┤
plot-worker (mercado cerrado) ───────────────┘
```

| | Por nuestra API (elegida) | `posthog-js` en el navegador |
| --- | --- | --- |
| Peso | Cliente de unas 40 líneas | 59 KB gzip (slim) o 143 KB (`no-external`), medidos con 1.457.10. `mobile-app.js` pesa 67 KB |
| CSP y Caddy | Sin cambios: `connect-src 'self'` ya alcanza | Proxy nuevo en Caddy (no está en el repo), o abrir la CSP en Caddy, Express y `vercel.json` |
| URLs con `google_ticket`, `twitch_ticket`, `phantom_state` | Nunca salen: no mandamos URLs | Hay que filtrarlas en cada evento |
| Identidad | La pone el servidor desde la sesión | La declara el navegador |
| Se pierde | Autocapture, session replay, heatmaps y Web Analytics | — |

Lo que se pierde no conviene en la primera versión: son pantallas con emails, saldos y pagos. Cloudflare ya mide visitas. Si después hace falta replay, se agrega `posthog-js` sin cambiar los nombres de eventos.

El envío usa `fetch` y no `posthog-node`: los despliegues actuales copian `dist/cloud` sobre la imagen anterior y no instalan dependencias nuevas, así que el import fallaría al arrancar.

## Identidad

- **Antes de entrar:** `anon-<uuid>` en `sessionStorage`. Sobrevive a un redirect en la misma pestaña y se borra al cerrarla. Sin cookies.
- **Con sesión:** `account.id`, el UUID interno. El servidor lo obtiene del bearer e ignora cualquier id de cuenta que mande el navegador.
- **Unión:** después del login, el cliente manda `signed_in` con su id anónimo y el servidor emite `$identify` con `$anon_distinct_id`. Solo acepta el formato `anon-<uuid>`, para que nadie pueda fusionar la cuenta de otra persona.
- **Logout:** se borra el id anónimo.
- **Global Privacy Control:** con esa señal, el navegador no manda eventos ni guarda el id. Los hechos del servidor se registran igual.
- **Límite conocido:** en móvil, Phantom puede volver en otro navegador. Ese recorrido previo queda sin unir. Se mide aparte con `method: phantom`.

## Eventos

Propiedades comunes: `network`, `environment`, `source` (`web` o `server`), `internal` y, en los eventos del navegador con sesión, `role` (`viewer` o `streamer`).

### Intención (navegador)

| Evento | Cuándo | Propiedades |
| --- | --- | --- |
| `landing_viewed` | Monta la landing | — |
| `app_opened` | Primera carga de `/app` | `entry` (`shared_channel`, `direct`), `channel`, `signed_in` |
| `signed_in` | El login inline u OAuth termina | `method` |
| `bet_sheet_opened` | Elige una opción | `market_id`, `channel` |
| `bet_confirm_tapped` | Confirma el importe | `market_id`, `channel`, `amount_plot` |
| `purchase_started` | Toca Buy | `package`, `method` |
| `card_checkout_opened` | Se abre la carga con tarjeta | `package` |
| `action_failed` | Falla login, apuesta o compra | `action`, `stage`, `code` (lista cerrada, nunca el mensaje) |

### Hechos (servidor)

| Evento | Se emite cuando | Propiedades |
| --- | --- | --- |
| `waitlist_joined` | El `INSERT` agregó una fila | — |
| `account_created` | `Accounts.login` devuelve `created: true` | `method` |
| `bet_placed` | La transacción de la apuesta está verificada en la red | `market_id`, `channel`, `option`, `amount_plot`, `wallet_kind` |
| `market_paid_out` | El worker ya no debe ningún cobro ni devolución del mercado | `market_id`, `channel`, `attempts` |
| `points_purchased` | El recibo del crédito está `finalized` | `amount_plot`, `currency` |
| `market_created` | Se insertó un mercado nuevo | `market_id`, `channel`, `origin` (`streamer`, `lol`) |
| `market_settled` | `chain_settled_at` pasa de vacío a tener fecha | `market_id`, `channel`, `result` (`resolved`, `canceled`, `never_created`) |

Los eventos de mercado no son de una persona: van con `distinct_id` `system` y `$process_person_profile: false`.

Las tablas de intents guardan solo la dirección on-chain del mercado. El servidor la compara con los 500 mercados más nuevos para obtener `market_id` y `channel`. Si no aparece, el evento sale sin esos dos campos.

**Nunca se envía:** email, nombre, login del espectador, wallet, firma de transacción, tokens, tickets, título libre del mercado, texto de error ni IP del usuario. El canal de streamer sí se envía: es público y responde la pregunta 4.

## Sin duplicados ni pérdidas en apuestas y compras

Tres características del código condicionan el diseño:

1. **El navegador dispara la conciliación.** El worker no concilia apuestas ni compras. Si alguien cierra la app después de firmar, el hecho se registra cuando vuelve.
2. **La misma confirmación se puede consultar muchas veces.** PostHog descarta duplicados solo si coinciden `uuid`, evento, `distinct_id` y día UTC. Por eso el `uuid` se deriva de evento + id de la operación, y `timestamp` es siempre el `created_at` guardado, no la hora de envío.
3. **El estado `submitted` significa cosas distintas.** En la wallet gestionada ya se verificó la transacción; en Phantom solo se transmitió. `bet_placed` sale con `submitted` o `confirmed` para la gestionada, y solo con `confirmed` para Phantom.

El importe y la opción se leen de la instrucción guardada, no del navegador. El `distinct_id` es la cuenta de la sesión que consulta, y la operación tiene que ser de su wallet.

PostgreSQL y la cadena siguen siendo la fuente de verdad. Si PostHog está caído, se pierden eventos, nunca operaciones. Como los `uuid` son estables, se pueden reenviar desde la base.

## Implementación

### Fase 0 — Cuenta y decisiones (vos, unos 20 minutos)

- Crear la organización en **PostHog Cloud EU**. La región se elige al registrarse.
- El plan gratis incluye un proyecto y un millón de eventos por mes. Usarlo solo para producción; las pruebas van a un receptor falso local.
- Activar el descarte de IP en el proyecto.
- Pasar la project API key (`phc_…`). No hace falta una personal key.

### Fase 1 — Transporte e identidad (PR 1)

| Cambio | Archivo |
| --- | --- |
| Catálogo de eventos con Zod, estricto, compartido por cliente y servidor | `src/analytics/events.ts` (nuevo) |
| Cola en memoria: lotes de 50 o cada 5 s, timeout de 3 s, un reintento, máximo 1000 eventos, `$geoip_disable: true`. Sin key no hace nada | `src/cloud/analytics.ts` (nuevo) |
| `POST /api/events`: un evento por pedido, solo los de intención, responde 204. Va **antes** del límite `public`, con su propio cupo, para no gastar el de la app | `src/cloud/app.ts` |
| Vaciar la cola en `SIGTERM`, con tope de 3 s | `src/cloud/server.ts`, `src/cloud/worker.ts` |
| `track()`: `fetch` con `keepalive`, agrupa, nunca lanza ni bloquea la UI | `src/ui/lib/analytics.ts` (nuevo) |
| `POSTHOG_KEY`, `POSTHOG_HOST`, `POSTHOG_INTERNAL_ACCOUNTS` | `.env.example` |
| Eventos de landing, apertura, login y lista de espera | `landing.tsx`, `mobile-app.tsx`, `auth-gate.tsx`, `waitlist.ts`, `accounts.ts` |
| Política de privacidad | `public/privacy.html` |

`POSTHOG_INTERNAL_ACCOUNTS` marca las cuentas del equipo con `internal: true`, para excluirlas de los tableros.

La política se publica **en el mismo despliegue o antes**. Tiene que nombrar PostHog (UE), los datos, el motivo, la conservación y cómo pedir el borrado. Se corrigió también el alojamiento, que mencionaba Vercel y Railway. Si vas a abrir la beta en la UE, hacé revisar el uso de `sessionStorage` sin banner.

### Fase 2 — Apuestas, compras y mercados (PR 2)

| Cambio | Archivo |
| --- | --- |
| Emitir `bet_placed` y `points_purchased` después de la respuesta del servicio, en un solo lugar | `src/markets/solana-provider.ts` |
| Leer opción, importe y mercado desde la instrucción guardada | `src/cloud/plot/operation-analytics.ts` (nuevo) |
| `market_created`: distinguir inserción de reintento; emitir después del commit | `src/cloud/create-market.ts` |
| `market_settled` y `market_paid_out`: emitir solo si el `UPDATE` cambió una fila | `src/cloud/plot/twitch.ts` |
| Eventos de intención y `action_failed` | `plot-market-panel.tsx`, `plot-funding-panel.tsx`, `phantom-funding.tsx` |

No hay migraciones. Ningún `await` de analítica entra en una transacción ni retrasa una respuesta.

### Fase 3 — Tableros (sin código)

1. **Activación:** `app_opened` → `signed_in` → `points_purchased` → `bet_placed`, abierto por `entry` y `method`, con ventana de 7 días. El paso de compra es opcional.
2. **Apuesta:** `bet_sheet_opened` → `bet_confirm_tapped` → `bet_placed`.
3. **Compra:** `purchase_started` → `points_purchased`, por `method`.
4. **Retención semanal** de `bet_placed`.
5. **Canales:** mercados creados y aperturas por canal. Las apuestas por canal usan `bet_placed`, que lleva `channel`.
6. **Fallas:** `action_failed` por `action`, `stage` y `code`.

Alerta: cero `bet_placed` en 24 h con `bet_confirm_tapped` mayor que cero.

### Después, solo si hace falta

- **Feature flags:** evaluarlos en el servidor, cuando haya un experimento concreto.
- **Errores del servidor:** hoy varios `catch` descartan el error. Es un trabajo aparte.
- **Session replay:** requiere `posthog-js`, consentimiento, enmascarado total y excluir login y compra.

## Pruebas

- **Privacidad:** el esquema rechaza propiedades desconocidas. Un evento con email, wallet o ticket no pasa.
- **Identidad:** un bearer manda sobre el id enviado; un id anónimo que no sea `anon-<uuid>` se rechaza.
- **Duplicados:** conciliar tres veces la misma apuesta produce el mismo `uuid` y `timestamp`.
- **Phantom:** `submitted` no emite `bet_placed`; `confirmed` sí.
- **Instrucción:** codificar con `src/plot/instructions.ts` y decodificar da los mismos valores.
- **Aislamiento:** con PostHog caído, lento o sin key, apostar, comprar y apagar el servidor siguen funcionando.
- **E2E a 360 px:** con `/api/events` bloqueado, el flujo completo funciona y no aparece ningún error.
- **CSP:** `tests/content-security-policy.test.ts` pasa sin cambios.

## Salida a producción

1. Probar con un receptor local y después con un envío real. Confirmar en PostHog la unión anónimo → cuenta y el descarte de un duplicado: son los dos comportamientos que dependen de ellos.
2. Coordinar con el agente de instabox y comprobar que la rama contiene `origin/main`.
3. Desplegar API y worker sin key: no cambia nada. Después, web con la nueva política.
4. Agregar la key a `plot-onchain.env` y recrear API y worker.
5. A las 24 h, comparar `bet_placed` y `points_purchased` con PostgreSQL. Objetivo: diferencia menor al 2 %.

**Vuelta atrás:** quitar `POSTHOG_KEY` y recrear API y worker. No hace falta desplegar código.

## Estimación

| Fase | Tamaño |
| --- | --- |
| 1 | 1 a 1,5 días |
| 2 | 1 a 1,5 días |
| 3 | medio día, con algunos días de datos |

## Fuentes

- [Deduplicación de eventos](https://posthog.com/docs/data/events)
- [API de captura y lotes](https://posthog.com/docs/api/capture)
- [Instalación segura del SDK web](https://posthog.com/docs/libraries/js/security)
- [Control de datos y modo sin cookies](https://posthog.com/docs/privacy/data-collection)
- [Precios](https://posthog.com/pricing)
