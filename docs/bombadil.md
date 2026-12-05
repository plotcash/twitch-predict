# Bombadil: exploración de la UI por propiedades

[Bombadil](https://github.com/antithesishq/bombadil) recorre la app solo en Chrome (clicks, texto, scroll, atrás, recargar) y verifica en cada estado las propiedades de `bombadil/spec.ts`. No reemplaza a Playwright: Playwright fija los flujos conocidos y Bombadil busca los estados que nadie probó. Manual: <https://antithesishq.github.io/bombadil/>.

## Correrlo

```bash
npm run build                      # sirve dist/web
npm run test:explore               # 3 minutos contra el servidor de E2E, a 360 px
BOMBADIL_TIME_LIMIT=20m npm run test:explore
BOMBADIL_PATH=/ npm run test:explore   # empieza en la landing en vez de /app
```

`scripts/bombadil.sh` levanta `scripts/e2e-server.ts` con un PostgreSQL descartable, firma una wallet de prueba (`scripts/bombadil-session.ts`) y corre `bombadil browser test`. Sale con 0 si no hubo violaciones, 2 si alguna propiedad falló y otro código si hubo un error. Usa el puerto 1358, así que no se puede correr al mismo tiempo que Playwright.

## Cuando falla

El log dice qué propiedad falló, con qué valores y tras qué acción. El trace queda en `bombadil-output/run.trace`:

```bash
npx bombadil browser inspect bombadil-output/run.trace     # timeline con capturas, estado antes y después
npx bombadil trace bombadil-output/run.trace --screenshots bombadil-output/shots
```

Para reproducirlo, levantá el servidor (por ejemplo, con `scripts/bombadil.sh` y un tiempo largo) y usá el comando `--reproduce` que imprime Bombadil, con las mismas opciones. Una vez entendido el bug, escribí un test de Playwright que lo fije.

## La especificación

`bombadil/spec.ts` usa todo lo que exporta:

- Las propiedades por defecto: sin errores de consola, sin excepciones ni promesas rechazadas y sin respuestas HTTP 4xx o 5xx.
- `noHorizontalScroll` y `buttonsAreTouchSized` (alto mínimo de 44 px), tomadas de las reglas mobile-first de `AGENTS.md`.
- Las acciones por defecto, con `clicks` filtrado: no toca "Log out" (revoca la sesión de la wallet de prueba) ni "Connect" (abre el OAuth real de Twitch, que rechaza el client id de E2E con un 400).
- `signInWithTestWallet`: en la pantalla de ingreso guarda el token de la wallet de prueba y recarga, porque Bombadil no puede manejar Phantom.

Una propiedad nueva es un `always(...)`, `eventually(...).within(n, "seconds")` o `next(...)` sobre valores que lee `extract(state => ...)` en el navegador. Ponele un nombre claro: es el que aparece en el reporte.

## CI

- En cada PR (y en la cola de merge), el job `Bombadil` de `ci.yml` explora 2 minutos la app con sesión y 2 minutos la landing. Si falla, sube `bombadil-output` como artifact.
- `.github/workflows/bombadil.yml` explora 20 minutos todas las noches y a pedido (Actions → Bombadil → Run workflow).

Cada corrida explora caminos distintos: si una PR falla en Bombadil, puede ser un bug que ya existía y que esta corrida encontró por primera vez. Reproducilo con el trace antes de culpar al cambio.

## Límites actuales

- La base de E2E no tiene mercados: con sesión, Bombadil recorre el feed vacío, el saldo y el perfil, pero no apuesta. Sembrar mercados en `scripts/e2e-server.ts` es el próximo paso para cubrir el flujo de apuestas.
- Las páginas de streamer y las de resolución no tienen links desde `/app`; para explorarlas hay que empezar ahí con `BOMBADIL_PATH`.
