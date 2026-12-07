# #135 Mostrar la apuesta y el pozo apenas la red confirma, sin esperar finalized ni el poll de 10 s

## Problema
Después de una acción, la app tarda en mostrar el resultado aunque la red ya lo tenga:

- **Todo es polling de 10 s.** Feed, cuenta y sesión se piden cada 10 s por separado (`src/ui/plot-market-panel.tsx:133`, `src/ui/mobile-app.tsx:42,118`); el overlay del streamer también. Un mercado nuevo, un cierre o un pozo que cambió por la apuesta de otro se ven con hasta 10 s de atraso, más lo que tarde el request.
- **Las lecturas esperan `finalized`.** Los pozos del feed y las posiciones se leen con commitment `finalized` (`src/cloud/plot/solana.ts:212-214`), que en devnet llega unos 13 s después de `confirmed`. Tras apostar, el viewer ve su apuesta como pendiente y el pozo sin cambiar durante ese tiempo, aunque el servidor ya verificó la transacción en `confirmed` (`src/cloud/plot/managed-intents.ts:115-118`).
- **El submit hace dos lecturas en serie con la fila bloqueada.** `ManagedIntents.submit` pide la transacción en `finalized` (que casi siempre falta todavía, según su propio comentario) y recién después en `confirmed` (`managed-intents.ts:117-118`): un round trip al RPC de más en el paso que el usuario está mirando.
- `GET /api/account/me` se repite cada 10 s aunque la cuenta casi nunca cambia.

No hay medición en producción del tiempo entre firmar y ver la apuesta reflejada; el issue del presupuesto de rendimiento deja el script y este issue agrega esa medición.

## Resultado esperado
El viewer ve su apuesta y el pozo actualizados apenas la red la confirma, y los cambios de otros llegan en un par de segundos, sin multiplicar los requests.

## Criterios de aceptación
- [ ] Desde que la wallet devuelve la firma hasta que la card muestra la apuesta y el pozo nuevo pasan 2 s o menos en el caso normal (se mide en el harness E2E y se informa el valor real de devnet si el dueño lo corre).
- [ ] Lo que se muestra antes de `finalized` se distingue de lo definitivo (texto, no solo color) y nunca habilita un cobro: los cobros y el saldo gastable siguen exigiendo el estado final de hoy.
- [ ] Si la transacción confirmada no llega a finalizar, la UI vuelve al estado real y avisa que no se cobró.
- [ ] El submit no hace llamadas al RPC en serie que se pueden hacer a la vez, y no cambia qué verifica.
- [ ] Un cambio de estado de un mercado (nuevo, cerrado, resuelto) o de su pozo llega a un viewer con la app abierta en 3 s o menos, sin aumentar los requests por minuto por viewer respecto de hoy. Si se usa un canal de push, hay fallback a polling y la pestaña oculta sigue sin preguntar (`src/ui/lib/poll.ts`).
- [ ] La sesión no se vuelve a pedir cada 10 s cuando nada indica que cambió; un logout en otro dispositivo o un cambio de rol se detecta igual en un tiempo acotado y documentado.
- [ ] En una resolución se siguen distinguiendo ganador y perdedor del resultado personal, con apuesta, cobro total y ganancia o pérdida neta con unidades (`AGENTS.md`).
- [ ] E2E del flujo apostar → ver reflejado, a 360 y 320 px, y baja el presupuesto de requests por 30 s de `tests/perf.e2e.ts`.

## Módulos y estado
De este issue: el commitment de las lecturas públicas en `src/cloud/plot/solana.ts`, `ManagedIntents.submit`, el ritmo de polling y el estado optimista en `src/ui/plot-market-panel.tsx`, `src/ui/mobile-app.tsx`, `src/plot/client-controller.ts`, `src/ui/streamer-app.tsx`.

No toca: cómo se arma la respuesta del feed (issue del feed, del que depende) ni las reglas de pago.

## Contexto
Auditoría de rendimiento del 2026-12-06. Riesgo alto: mostrar dinero antes de `finalized`.

## Qué está medido y qué es hipótesis
- **Medido:** nada; no hay medición del tiempo entre firmar y ver la apuesta reflejada.
- **Visto en el código:** el polling de 10 s, las lecturas en `finalized`, las dos lecturas en serie del submit.
- **Hipótesis a confirmar:** que `finalized` agregue unos 13 s en devnet (valor típico de la red, no medido acá). **El primer paso es medir ese tiempo en el harness y, si el dueño lo corre, en devnet.**

Depende de: #129, #132

