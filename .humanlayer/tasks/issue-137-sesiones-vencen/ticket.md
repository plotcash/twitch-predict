# #137 Las sesiones no vencen ni se pueden cerrar desde otro dispositivo

## Problema
Las sesiones de Plot no vencen. `plot_private.account_sessions` guarda solo el hash del token, la cuenta y `created_at` (`migrations/012-identity.sql`), y `accounts.me` acepta cualquier token que exista (`src/cloud/accounts.ts:27-31`). Una sesión solo termina con el logout explícito de ese dispositivo.

Consecuencias:
- Un token guardado en un dispositivo perdido o viejo sirve para siempre; el usuario no tiene cómo cerrar sus otras sesiones.
- La tabla crece sin límite: cada login agrega una fila que nunca se borra.

## Resultado esperado
Una sesión tiene una vida máxima y una vida por inactividad, y el usuario puede cerrar las demás.

## Criterios de aceptación
- [ ] Una sesión deja de servir después de un tiempo sin uso y de un máximo absoluto; los dos valores quedan documentados y son configurables.
- [ ] Usar la app renueva la inactividad sin escribir en la base en cada request (como mucho una escritura cada cierto intervalo).
- [ ] Las sesiones vencidas se borran solas.
- [ ] Desde el perfil se pueden cerrar las demás sesiones de la cuenta.
- [ ] Una sesión vencida lleva al login con un mensaje claro y sin perder las operaciones pendientes guardadas por wallet.
- [ ] La migración funciona con el código anterior: las sesiones existentes siguen sirviendo y empiezan a contar desde el despliegue.
- [ ] Tests unitarios de vencimiento y renovación, y un E2E del cierre de otras sesiones a 360 px.

## Módulos y estado
De este issue: el esquema y el ciclo de vida de `plot_private.account_sessions`, `src/cloud/accounts.ts` (sesiones) y la fila del perfil en `src/ui/mobile-app.tsx`.

Usa lo que deje el issue de costo fijo por request para leer la sesión; no vuelve a agregar round trips.

## Contexto
Auditoría del 2026-12-06. Riesgo alto: seguridad y migración.

## Qué está medido y qué es hipótesis
- **Visto en el código:** la tabla no tiene vencimiento y nada borra sesiones. No hay medición asociada.

Depende de: #130

