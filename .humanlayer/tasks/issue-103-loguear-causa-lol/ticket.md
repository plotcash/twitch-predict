# Loguear la causa cuando falla la creación automática de mercados de LoL

## Problema
El worker de producción registra de forma intermitente `LoL market creation unavailable for a configured streamer`. El `catch` vacío de `LolMarketCreation.tick` descarta el error, así que no sabemos qué falla, para qué canal ni si el streamer se queda sin mercados automáticos. Empezó a aparecer después del deploy del 2026-12-04.

## Resultado esperado
- Cuando falla la creación automática de un canal, el log dice qué canal y por qué (tipo y mensaje del error, sin secretos ni tokens), con un formato fácil de filtrar.
- Si la causa es un caso esperado (por ejemplo, sin partida en curso o un estado transitorio de la API de Riot o Twitch), no se loguea como error ni con spam en cada tick.
- Si la causa es un bug, se corrige.

## Criterios de aceptación
- [ ] El log de error incluye el canal y la causa, y nunca tokens, claves ni URLs con credenciales.
- [ ] Un test unitario cubre que un fallo en un canal no corta el tick para los demás y que el error queda registrado con su causa.
- [ ] Los casos esperados devuelven un estado en vez de lanzar, o se loguean en un nivel menor y sin repetirse en cada tick.
- [ ] Si se encuentra un bug real, tiene su test de regresión.

## Módulos
`src/cloud/lol-creation.ts` y sus tests. No tocar migraciones ni otros proveedores salvo que la causa esté ahí.

## Contexto
- `src/cloud/lol-creation.ts:258-261`: `tick()` con el `catch{}` que descarta el error.
- Es un piloto del workflow por issues (`docs/issue-workflow.md`): seguir todas las etapas.

Depende de: ninguno

