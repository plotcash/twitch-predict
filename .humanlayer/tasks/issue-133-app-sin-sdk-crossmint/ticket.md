# /app no pinta hasta descargar el SDK de Crossmint: LCP de 5,3 s en 4G

## Problema
`/app` no pinta nada útil hasta que termina una cadena de cinco pasos en serie. Medido contra plot.cash el 2026-12-06 con Playwright (Pixel 8, 360 px, 4G lenta + CPU ×4): **FCP 2,2 s y LCP 5,3 s**; el primer request de datos de producto (`/api/plot/v1/config`) sale recién a los **4,8 s**. Sin límite de red: LCP 1,0 s, 43 requests, 796 KB.

La cadena:
1. HTML → `mobile-app.js` (78 KB br).
2. `mobile-app.js` importa 19 chunks que el navegador descubre recién al ejecutarlo.
3. `ManagedWalletProvider` no monta la app hasta tener `/api/managed-wallet/config` **y** el SDK de Crossmint (`src/ui/managed-wallet-provider.tsx:24-43`): `crossmint-runtime` pesa 702 KB (169 KB br) y arrastra otros 8 chunks. Mientras tanto se ve un `LoadingState`, con un tope de 8 s.
4. Recién montada, la app pide `/api/plot/v1/config` (`src/ui/use-market-provider.ts`).
5. Después, mercados (hoy 1,7–3,1 s, ver el issue del feed) y la sesión.

Todo viewer paga el SDK de Crossmint antes de ver algo, aunque ya tenga sesión, entre con Phantom o solo quiera mirar el feed. Sin sesión además se dispara una llamada a `staging.crossmint.com/…/auth/social/google/start` al cargar, antes de que el usuario toque nada.

Otros costos del arranque: un `setInterval` cada 500 ms para detectar Phantom en dos componentes (`src/ui/mobile-app.tsx:51`, `src/ui/components/auth-gate.tsx:59`), que re-renderiza aunque no cambie nada.

## Resultado esperado
La app muestra su primera pantalla útil (login o feed) sin esperar al SDK de Crossmint, y los datos que necesita salen en paralelo desde el primer momento.

## Criterios de aceptación
- [ ] En `/app` a 360 px con 4G lenta + CPU ×4, el LCP baja a 2,5 s o menos (hoy 5,3 s) y el primer request de datos de producto sale antes de 1,5 s (hoy 4,8 s). Se informa antes y después con el script de medición.
- [ ] La primera pantalla se pinta sin haber descargado `crossmint-runtime`. El SDK se carga cuando hace falta (sesión gestionada existente que hay que restaurar, o el usuario elige Google o email) y se puede precargar en segundo plano sin bloquear.
- [ ] Un viewer con sesión gestionada sigue entrando sin re-login, y la app no se remonta ni repite los requests de arranque cuando el SDK termina de cargar (el problema que documenta el comentario de `managed-wallet-provider.tsx:20-23` no vuelve).
- [ ] Config de provider, config de wallet gestionada, sesión y mercados se piden en paralelo, no uno detrás del otro.
- [ ] Sin sesión, no sale ningún request a Crossmint hasta que el usuario elige ese método.
- [ ] El botón de Google o email responde al primer toque aunque el SDK todavía esté cargando: muestra estado de carga y continúa solo (áreas táctiles ≥ 44 px, sin depender de animaciones).
- [ ] La detección de Phantom no re-renderiza cada 500 ms cuando no cambió.
- [ ] Baja el presupuesto de requests y de JS inicial de `/app` en `tests/perf.e2e.ts`, y hay un E2E del arranque con y sin sesión a 360 y 320 px.
- [ ] Los E2E de login gestionado, Phantom y deep link móvil siguen pasando.

## Módulos y estado
De este issue: `src/ui/managed-wallet-provider.tsx`, `src/ui/mobile-entry.tsx`, el arranque de `src/ui/mobile-app.tsx`, `src/ui/use-market-provider.ts`, `src/ui/components/auth-gate.tsx`, `src/ui/managed-login-button.tsx`. Es dueño de cuándo se carga el SDK de Crossmint.

No toca: `scripts/build.ts`, `public/index.html`, fuentes, imágenes ni `deploy/Caddyfile` (issue de estáticos); tampoco el flujo de firma de Crossmint.

## Contexto
Auditoría de rendimiento del 2026-12-06. Leer `AGENTS.md` (mobile-first, sin wallet inyectada en móvil).

## Qué está medido y qué es hipótesis
- **Medido:** FCP, LCP, cantidad de requests, pesos y el orden de la cascada (Playwright contra plot.cash, sin sesión).
- **Visto en el código:** que el montaje espera la config y el SDK de Crossmint.
- **Sin medir:** el arranque con sesión iniciada. El objetivo de LCP de 2,5 s es una meta propuesta.

Depende de: #128

