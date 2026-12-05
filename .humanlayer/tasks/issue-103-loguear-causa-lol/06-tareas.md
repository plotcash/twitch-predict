# Spec y tareas (issue #103, complexity:low)

Diseño (sin preguntas abiertas): cambio acotado a `src/cloud/lol-creation.ts` y su test unitario nuevo `src/cloud/lol-creation.test.ts` (seguir el estilo de los tests unitarios existentes, p. ej. `lol-next-game.test.ts`/`lol-resolution.test.ts`; revisar cómo se corren con `npm test`).

## Tarea 1 — Loguear la causa y distinguir casos esperados
1. `tick()` deja de usar `catch{}` vacío. Un fallo en un canal NO corta el tick para los demás (sigue el bucle).
2. Fallos esperados (CA3): errores de proveedores externos en `create()` (`this.sources.stream.info`, `this.sources.live.status`: Twitch/OP.GG caídos o con respuesta transitoria) pasan a devolver un estado (`{status:'upstream_unavailable'}`) en vez de lanzar. `live.status` por cuenta: usar `Promise.allSettled` y, si alguna falla, devolver ese estado. `tick()` loguea esos estados a nivel `console.warn`, una sola vez por canal+motivo hasta que el canal vuelva a otro estado (o pasen 30 min), no en cada tick. Los demás estados esperados (`not_streaming_lol`, `match_in_progress_or_unknown`, `waiting_for_next_ranked`, etc.) no se loguean.
3. Fallos inesperados (excepción en `create()`, p. ej. base de datos o `registerMarket`): `console.error` con una línea JSON filtrable: `{"event":"lol_market_creation_failed","channel":"<canal>","errorType":"<error.name o constructor>","message":"<mensaje saneado>"}`. Saneado: redactar tokens/claves/credenciales (`Bearer ...`, `key=`/`token=`/`api_key=`/`secret=`/`password=`/`authorization` valores, `user:pass@` en URLs, query strings de URLs, cadenas largas base58/hex/base64 ≥32 caracteres) y truncar a 300 caracteres. Nunca loguear `error.stack`, `cause` ni el objeto del error. Mismo dedupe por canal+tipo+mensaje (30 min) para no hacer spam.
4. Exportar helpers pequeños y testeables (p. ej. `describeError`/`sanitizeErrorMessage`) solo si hace falta para los tests.
5. Si al leer el código se encuentra un bug real que explique "intermitente" (candidato: `Promise.all` de `live.status` hace que una cuenta con error de OP.GG aborte todo el canal; ya cubierto por 2), cubrirlo con test de regresión.

## Tests unitarios (CA → test)
- CA1: error con mensaje que contiene token/clave/URL con credenciales → el log incluye canal, tipo y causa pero no el secreto.
- CA2: con dos canales, el primero lanza (p. ej. `create` falla) y el segundo igual se procesa; `console.error` registrado con canal y causa.
- CA3: fallo de `live.status`/`stream.info` → estado `upstream_unavailable`, no `console.error`, `console.warn` una sola vez tras dos ticks consecutivos.
- CA4: regresión de `Promise.all` → una cuenta con error de OP.GG devuelve `upstream_unavailable` en vez de lanzar.
Usar fakes de `Database` y `LolCreationSources` y espías de `console` (restaurar tras cada test). Sin tocar migraciones ni otros proveedores.
