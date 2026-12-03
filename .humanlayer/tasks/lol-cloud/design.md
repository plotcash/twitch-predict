# Operador de LoL en cloud · diseño para revisión

Base 731e0a9 de origin/main. Rama feat/lol-cloud. Alcance confirmado por Ramiro: recuperar la pestaña de operador para configurar streamers y sus perfiles de LoL y automatizar la creación. Mantener el login actual. El flujo de apuestas y liquidación queda fuera de este cambio.

## Qué verifiqué

- El formulario manual de src/ui/plot-streamer-manager.tsx llama a POST /api/plot/manage/create con title, options, durationSeconds e intentId. src/cloud/app.ts obtiene el streamer de la sesión actual, registra el mercado y le pide al proveedor que lo cree. El worker actual reintenta la creación pendiente.
- La pestaña anterior en la revisión a19660a deja al operador elegir un canal, buscar perfiles por nombre o Riot ID, inspeccionar la partida en Twitch y OP.GG, gestionar varias cuentas y encender la creación automática. Su cliente de API usa /api/pair, una ruta que solo existía en el servidor eliminado. Varias partes de la pantalla dependían del catálogo anterior de puntos.
- Los adaptadores de búsqueda, historial, partida en curso y visión siguen en main. Las reglas de elección del momento de apertura y líneas KDA se pueden recuperar del prototipo. El código de registro del formulario ya permite delegar en el proveedor actual.

## Diseño implementado

1. Recuperar la pantalla /operador/lol y las acciones que configuran el descubrimiento. Reutilizar la búsqueda, la verificación de candidatos y la ayuda visual que ya existían, guardar la configuración por canal en PostgreSQL y mostrar los mercados creados con sus IDs. Montar la página y los endpoints en la aplicación cloud que se usa en local y producción. Incorporar la ruta pública al proxy web cuando el proxy sirve los HTML.
2. La pestaña tiene acceso global con una contraseña maestra elegida por Ramiro. El servidor toma la contraseña de PLOT_LOL_OPERATOR_PASSWORD, limita los intentos y emite una cookie HttpOnly firmada que vence en ocho horas. El operador selecciona o agrega un canal y verifica sus cuentas de LoL. El perfil se registra por ID de Twitch. Si todavía no hay una wallet habilitada para el streamer, el mercado utiliza la wallet de Plot como receptora de la comisión. La automatización sigue después de cerrar la pestaña.
3. Extraer el caso de uso que ya ejecuta POST /api/plot/manage/create a una función compartida. El formulario sigue entrando por su mismo endpoint y el worker llama esa función dentro del backend. La función recibe el titular de la comisión, el canal verificado y el mismo payload del formulario. Mantener la identidad de mercado, el registro de creación y la reconciliación que usa el proveedor.
4. El worker de LoL lee configuraciones activas, confirma categoría y estado del juego, y genera ganador y las variantes de kills, muertes y asistencias cuando hay historial suficiente. Usa un intentId estable por ronda y variante. Persiste la ronda y las creaciones para que reinicios, reintentos o dos ticks no dupliquen mercados. La pantalla permite desactivar la lectura automática y consultar lo que se creó.
5. Validar con PostgreSQL local, la aplicación cloud y proveedores simulados: el operador configura el canal y verifica el perfil, un tick genera los mismos payloads del formulario, un segundo tick o reinicio conserva los IDs y el catálogo actual muestra los mercados. Verificar la resolución de la ruta de página a través del mismo montaje web que se despliega.

Estado: implementación local. Activación por PLOT_LOL_CREATION_ENABLED en API y worker. La contraseña se configura solo en la API con el mecanismo de secretos. El archivo de la pantalla se empaqueta en operador/lol/index.html para el servidor cloud y el proxy de archivos estáticos.
