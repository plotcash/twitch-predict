---
type: research
task: issue-137-sesiones-vencen
section: B (preguntas 5-7)
---
# Research web: sesión, pendientes y perfil (solo estado actual)

## 5. La sesión en la web
- Token en `localStorage['pointsToken']` (`src/ui/lib/session.ts:2`); `mobile-app.tsx:29` crea `createAccountClient('', {get,set,clear})` sobre esa clave. Se manda como `Authorization: Bearer` (`session.ts:9-10`, `account-client.ts:7`).
- Se guarda al loguear: Twitch `mobile-app.tsx:138-140`, Google `:135`, Crossmint `auth-gate.tsx:70` (+`plotLoginMethod`), Phantom escritorio `auth-gate.tsx:46`, Phantom móvil `phantom-mobile.ts:36`.
- Logout (`mobile-app.tsx:67-74`): `Promise.allSettled([authRequest('/api/account/logout'), managed.logout()])`; borra `pointsToken`, `previousPointsToken`, `plotLoginMethod`, claves con prefijo `plot.session.v1.`; borra `sessionStorage.plotSharedChannel`, `forgetVisit()`, `location.replace('/app')`. Comentario `:69`: "pending operations stay saved per wallet".
- 401 hoy: `client.me()` (`account-client.ts:12-14`) limpia el token solo si sigue siendo el mismo. `useSnapshot.refresh` (`mobile-app.tsx:38`) trata 401 como "sin cuenta" → `signedIn=false` → `AuthGate`. Sin mensaje de sesión vencida. Poll cada 10 s (`:42`). Error ≠401 en la primera lectura → `ErrorState` (`:116`). `apiRequest` lanza error con `.status`, no limpia nada. `AuthGate.social` (`auth-gate.tsx:25-27`) hace `GET /api/points/me` y en 401 borra `pointsToken`.
- Paneles que leen `localStorage.pointsToken` directo no pasan por `clear`.
- Login: ruta `/app`; sin identidad se renderiza `AuthGate` (`mobile-app.tsx:117`), `<section aria-label="Sign in">`, textos "Your account, also on stream." / "Access your points and bets from chat and the dashboard."; botones "Continue with Phantom" y "Continue with Google or email". Errores: `<p className="auth-error" role="alert">`. Tras login: `onSignedIn` → `refresh()` → `#markets`.

## 6. Operaciones pendientes por wallet
| Clave localStorage | Dónde |
|---|---|
| `plot.sol.purchase.v1.<scope>` | `src/plot/sol-purchase.ts` |
| `plot.<sol\|usdc>.purchase.v1.<scope>` (scope `${origin}\|${wallet}`) | `src/plot/managed-wallet.ts:69`, `plot-funding-panel.tsx:72` |
| `plot.managed.intent.v1.<scope>` | `src/plot/managed-wallet.ts:130` |
| `plot.intent.v1.<scope>` | `src/plot/plot-intent-client.ts:49` |
| `plot.usdc.topup.v1.<origin>\|<wallet>` | `plot-funding-panel.tsx:57-58` |
| `market.purchase.v1.<json>` | `provider-purchase-panel.tsx:15` |
| `plotPhantomMobile` (vence 5 min) | `phantom-mobile.ts:5-14` |
Se limpian al finalizar o abandonar (`abandon()`), no en logout ni en 401. Test: `tests/managed-app.e2e.ts:77,83` deja `plot.managed.intent.v1.x` y espera que sea lo único que queda tras logout.

## 7. Perfil (`mobile-app.tsx:51-86`, componente `Profile`; CSS `public/mobile-app.css`)
- Orden: avatar + nombre; link "Connect Twitch"; dos `Glass` (Plays, Claimed); "Connected accounts" (filas Twitch Connect/Disconnect, Phantom, Google); `StreamerChannelConfig`/`PlotStreamerManager`; `ErrorState` con `disconnectError`; botón "Log out".
- Sin confirmaciones: logout y Disconnect actúan al primer toque ("Logging out…", "Disconnecting…", `disabled`).
- Estilos: `.phone-logout` (`mobile-app.css:481-482`, min-height 44px, borde `#ffffff24`, cápsula); `.phone-connected-row` (`:139`, min-height 64px, radio 18px, fondo `rgb(255 255 255/.04)`); `.phone-connected-action` (`:144`, min-height 36px); `.phone-connected-disconnect` (`:149-151`, borde `rgb(255 120 120/.45)`, texto `#ffb4b4`). Debajo de `22rem` la acción ocupa el ancho completo.
- `components/sheet.tsx`: `<dialog>` con `locked`/`onClose`, usado por `bet-sheet.tsx`, `bet-top-up-sheet.tsx`.

### Tokens `DESIGN.md`
Fondo `#080808`; superficie `rgb(27 23 21/.66)`; sheet `#141614f5`; texto `#f4f0ed`, secundario `#b6b1ad`, terciario `#8f8a86`; borde `#ffffff1c`; acento `#ff9c78`; positivo `#91e9bd`; negativo `#ff9aa8`; error `#ffbaad` sobre `#ff8d7410` (`:94`); destructivo `#e5566f` con etiqueta explícita (`:96`). Inter 13-14px; base 4px; botones radio 999px, mín 44×44, focus-visible 2px.

## Testing patterns
`tests/managed-app.e2e.ts:74-84`: mockea `**/api/account/me` con `page.route`, siembra `pointsToken` con `addInitScript`, viewport 320×640, comprueba botón ≥44px, región `Sign in` y claves restantes de localStorage. No hay test de 401 ni de sesión vencida en la web.
