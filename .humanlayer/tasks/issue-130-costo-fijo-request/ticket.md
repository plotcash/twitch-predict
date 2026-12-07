# Issue #130: Bajar el costo fijo de cada request de API (rate limit, sesión y config sin caché)

## Problema
Todo request a `/api/**` paga un costo fijo antes de hacer su trabajo, y ese costo es el piso de latencia de la app:

1. **Rate limit como escritura en la base.** El middleware llama a `documents.allowRequest` en cada request (`src/cloud/app.ts:121-126`), que hace un `INSERT … ON CONFLICT DO UPDATE` sobre **una sola fila** por namespace (`src/cloud/database.ts:53-54`). Es un round trip más y además todos los requests de la app se serializan sobre el lock de esa fila. `/api/events` hace otra escritura igual (`app.ts:111`).
2. **Sesión en dos queries por request.** `accounts.me` busca la sesión y después arma el perfil con un join de cinco tablas y un `EXISTS` (`src/cloud/accounts.ts:9-31`). Lo llaman casi todos los endpoints, incluidos los que solo necesitan el id y la wallet (`provider-router.ts:19`).
3. **Config estática sin caché.** Un middleware global pone `Cache-Control: no-store` a todo (`app.ts:62`). `/api/plot/v1/config`, `/api/plot/v1/packages`, `/api/managed-wallet/config`, `/api/google/config`, `/api/twitch/config` y `/api/auth/config` no cambian entre despliegues y se piden en cada carga; dos de ellos bloquean el primer render de `/app`.

Medido contra plot.cash el 2026-12-06 (TTFB): `/live` (sin base) 105–190 ms; `/api/health` (3 queries) 190–265 ms: cada query suma del orden de 25 ms. Un viewer con sesión hace por ciclo de 10 s al menos 4 requests autenticados (`/api/account/me`, `/api/plot/v1/markets`, `/api/plot/v1/account` por provider, estado del intent), cada uno con sus 3 round trips fijos.

## Resultado esperado
Un request autenticado típico hace a lo sumo un round trip a la base antes de su trabajo, y la config estática no viaja al origen en cada carga.

## Criterios de aceptación
- [ ] El rate limit no hace una escritura a la base por request ni serializa los requests sobre una fila. Sigue limitando por ventana con los mismos topes (1200/min público, 120/min auth, y los propios de waitlist, events y bot), y sigue funcionando con más de una instancia de la API o el error por instancia queda acotado y documentado.
- [ ] Resolver la sesión de un request cuesta a lo sumo una query, o ninguna cuando se repite dentro de una ventana corta. Cerrar sesión, desvincular una identidad y perder el rol de streamer surten efecto de inmediato (no los tapa una caché).
- [ ] Los endpoints de config estática responden con una política de caché explícita (el navegador y Cloudflare los reutilizan) y siguen sin exponer nada que dependa del usuario. Todo lo demás conserva `no-store`.
- [ ] `/api/health` mide lo mismo que hoy.
- [ ] Un test cuenta las queries de un request autenticado típico (`GET /api/account/me`, `GET /api/plot/v1/account`) y falla si superan el presupuesto.
- [ ] Tests del rate limit: tope, ventana nueva, 429 con `Retry-After`.
- [ ] La latencia de `GET /api/account/me` contra plot.cash baja al menos a la mitad de su exceso sobre `/live` (se informa antes y después en la PR).

## Módulos y estado
De este issue: el middleware y el rate limit de `src/cloud/app.ts`, `allowRequest` en `src/cloud/database.ts`, la resolución de sesión en `src/cloud/accounts.ts`. Es dueño de `plot_private.request_limits` y de cómo se lee `account_sessions`.

No toca: la lectura de mercados ni de cuenta on-chain (otros issues), ni el vencimiento de sesiones (otro issue, depende de este).

## Contexto
Auditoría de rendimiento del 2026-12-06. Riesgo alto: rate limit y sesiones son seguridad.

## Qué está medido y qué es hipótesis
- **Medido:** `/live` 105–190 ms y `/api/health` 190–265 ms contra plot.cash.
- **Visto en el código, sin medir su costo:** la escritura del rate limit por request, las dos queries de sesión, el `no-store` global.
- **Hipótesis a confirmar:** que cada query cueste unos 25 ms (deducido de comparar esos dos endpoints) y que el lock de la fila del rate limit serialice requests de forma notable con el tráfico actual. No se midió ningún endpoint con sesión en producción. **El primer paso es medir el desglose de un request autenticado y dejarlo en la PR.**

Depende de: ninguno

