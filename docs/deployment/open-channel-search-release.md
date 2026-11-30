# Canales abiertos y buscador de Twitch

Worktrunk creó feat/open-channel-search-release desde fix/spotlight-behind-cards (a676ca0), limpio, en /Users/ramiro/.t3/projects/twitch-predict.feat-open-channel-search-release. Se integró origin/main (918d8f3) conservando su reconciliación de predicciones, resolución liquid glass y PnL. Los conflictos de bundles se resolvieron regenerándolos; los de fuente conservaron la configuración cloud, búsquedas y cambios de main. Se mantienen los checkouts previos.

Se elimina la restricción de canales de la ruta cloud de seguimiento. Se sigue exigiendo una sesión de wallet y un nombre válido; el worker conserva la responsabilidad de crear y resolver réplicas. PLOT_CHANNELS queda como lista inicial, no como permiso. Esta decisión del usuario sustituye el límite del piloto descrito en vercel-plan.md y cloud-work-receipt.md.

El buscador del panel web acepta usuario, @usuario y enlaces canónicos de Twitch. Muestra el canal activo y consulta sus mercados. La extensión de Chrome se retiró.

La prueba SQL real verifica alta fuera de la lista inicial, normalización, deduplicación concurrente, rechazo sin sesión, rechazo de URLs en el backend y ausencia de permiso de operador.

Se incluyen en el PR la app Expo y el despliegue cloud que estaban en las ramas anteriores. La verificación Android previa y sus límites siguen documentados: falta validación física de Seeker/Phantom y no se atribuye a esta entrega una apuesta nueva en cadena real. El APK existente se preserva. Sin wallet operadora configurada, las operaciones manuales siguen bloqueadas.

Validación final: npm run check con PostgreSQL local real, 59 pruebas aprobadas y ninguna omitida; typecheck, lint y build aprobados. Checks de Expo aprobados. Suite E2E completa: 42 aprobados y 7 omitidos (modo Byte separado, cloud opt-in y modos de cadena legacy). Los casos de resolución incorporados desde main se incluyen en esa suite. El servidor PostgreSQL temporal es exclusivo de esta tarea y no contiene datos cloud.
