# DESIGN.md · Plot

Guía de diseño de la app de Plot (feed de mercados, detalle, sheets, perfil y panel del streamer). Describe la UI **tal como está hoy**: sirve para que cualquier pantalla nueva se vea como el resto. Si algo nuevo no encaja en estas reglas, primero se agrega aquí y después al código.

Fuente de verdad del código:

| Qué | Dónde |
| --- | --- |
| Estilos de la app (tema, tarjetas, sheets, feed) | `public/mobile-app.css` (CSS escrito a mano, no se genera) |
| Tokens base, botones "liquid metal", marca | `src/ui/plot.css`, `src/ui/app-materials.css` → compilados en `public/points-ui.css` (`src/ui/theme.css`) |
| Componentes compartidos | `src/ui/components/` (`button.tsx`, `phone-glass.tsx`, `user-market-card.tsx`, …) |
| Catálogo visual | `/components.html` (`src/ui/catalog.tsx`) |
| Showcases de exploración | `public/*-options.html` (datos de ejemplo, sin transacciones) |

---

## 1. Principios

1. **Mobile-first.** Se diseña y se valida a **360 px** (y se revisa a 320 px); después tablet y desktop. El popup de la extensión de navegador está en retiro: no se diseña para él.
2. **Una acción principal por pantalla**, al alcance del pulgar (zona inferior). Las acciones secundarias van en botones de contorno o en texto.
3. **Lectura inmediata.** Pregunta → pozo → reparto → opciones. Lo demás (detalle, historial) se abre aparte.
4. **Oscuro, cálido y con vidrio.** Fondos casi negros, superficies translúcidas y un único color de acento por tema.
5. **El color no es el único mensaje.** Todo estado lleva texto o icono además del color (✓ Winner, ✕ Lost, ☀ Bounty, "Goal reached").
6. **Sin depender de animación.** Las animaciones decoran; nada se comunica solo con movimiento. Se respeta `prefers-reduced-motion`.
7. **Unidades siempre explícitas.** `pts`, `USDC`, `SOL`. Nunca un número suelto que represente dinero o puntos.

---

## 2. Tipografía

**Una sola familia de lectura: Inter.** Fraunces (la serif) está retirada: ningún título, sheet ni encabezado nuevo usa serif, y los usos que queden se migran a Inter.

| Uso | Familia | Peso / tamaño | Notas |
| --- | --- | --- | --- |
| Texto, controles, etiquetas | Inter | 400–500 · 13–14 px | `line-height:1.5` |
| Títulos de tarjeta (`.phone-market h2`) | Inter | 600 · 23 px · `line-height:1.18` | `letter-spacing:-.035em`, `max-width:32ch` |
| Títulos de sheet (`.phone-sheet-head h2`) | Inter | 600 · 26 px | Ej.: "Yes", "Add bounty" |
| Cifras grandes (pozo, saldo) | Inter | 500 · 23 px | `letter-spacing:-.04em` |
| Cifras destacadas (ganancias, odds en Jade, montos del panel) | Space Grotesk | 500–700 | `letter-spacing:-.06em`, `tabular-nums` |
| Wordmark "Plot!" | Space Grotesk 700 (`.phone-wordmark`), la imagen `/brand/plot-logo.webp` 480 × 212 con transparencia (`.plot-logo`) o, en el titular de la landing, el wordmark animado: WebP de 525, 1050 y 1575 px en `srcset` (`/brand/plot-wordmark-{525,1050,1575}.webp`) | — | El "!" va en el color de acento. El JS pide la URL con `assetUrl()` (`src/brand.ts`) |
| Metadatos (estado, "18 people", "pts at stake") | Inter | 400 · 11–12 px | Color atenuado |

Reglas:
- `font-variant-numeric: tabular-nums` en todo lo que muestre cifras.
- Títulos con `letter-spacing` negativo (entre −.025 y −.05 em); el texto corrido va sin tracking.
- `overflow-wrap:anywhere` en títulos y nombres de opciones (los nombres de canal y de opción pueden ser largos).
- Las fuentes son locales (`public/fonts/`); no se consultan servicios de fuentes.
- `public/fonts/inter.woff2` y `public/fonts/space-grotesk.woff2` son subsets generados (Inter 400–800, Space Grotesk 400–700, solo latín ampliado y puntuación): un carácter fuera del subset cae a `system-ui`. No se editan a mano ni se reemplazan por la fuente completa.
- Regenerar fuentes e imágenes: `npm run assets`, desde los originales de `assets/fonts/` y `assets/brand/` (no se publican). Escribe `public/fonts/*.woff2` y `public/brand/plot-wordmark-*.webp`; la salida se commitea. Si cambia el texto de la UI con caracteres nuevos, ampliá `FONT_TEXT` en `scripts/optimize-fonts.ts` y volvé a correrlo.

---

## 3. Color

### Base (tema Ember, el predeterminado)

| Token | Valor | Uso |
| --- | --- | --- |
| Fondo de la app | `#080808` / `#090807` | `body`, `.phone-app` |
| Superficie de tarjeta | `--surface: rgb(27 23 21 / .66)` + blur | `PhoneGlass` |
| Superficie de navegación | `--nav-surface: rgb(25 21 19 / .84)` | header y tabs |
| Sheet | `#141614f5` | `.phone-bet-sheet` |
| Texto principal | `#f4f0ed` / `#f2f2f2` | |
| Texto secundario | `#b6b1ad` · `#aea59e` | metadatos y etiquetas |
| Texto terciario | `#8f8a86` · `#98938f` | notas ("Sample · No transactions") |
| Línea / borde | `#ffffff1c` (10–14 % blanco) | bordes de sheets e inputs |
| Relleno sutil | `#ffffff08` → `#ffffff18` (activo) | chips, inputs, botones secundarios |
| Acento (Ember) | `--accent: #ff9c78` · marca `#ff7049` | estado "Open", tab activo, wordmark, feedback |

### Tonos de decisión (`data-choice-tone`)

Cada tarjeta y cada sheet de apuesta toman el tono de la opción elegida. Se definen con dos variables: `--choice-rgb` (para fondos y bordes con alfa) y `--choice-ink` (para el texto).

| Tono | `--choice-rgb` | `--choice-ink` | Uso |
| --- | --- | --- | --- |
| `positive` (primera opción) | `89 210 155` | `#91e9bd` | Yes / primera opción, ganancias |
| `negative` (segunda opción) | `255 108 127` | `#ff9aa8` | No / segunda opción, pérdidas |
| `neutral` | — | — | sin selección |

Los botones de opción usan el material **liquid metal** (`.liquid-metal-surface`): verde para `positive` (`#42c98a`) y rojo para `negative` (`#ff646f`). La barra del pozo (`.phone-pool-split`) usa los mismos colores, en el mismo orden.

### Incentivo de Byte (USDC)

Color propio, que no se mezcla con los tonos de apuesta:

| Token | Valor |
| --- | --- |
| `--incentive-rgb` | `245 196 81` |
| `--incentive-ink` | `#ffd77a` |
| Moneda USDC | círculo `#2775ca` con "$" blanco |

### Estados

| Estado | Color | Siempre con |
| --- | --- | --- |
| Error | texto `#ffbaad` sobre `#ff8d7410` (`.phone-error`), alertas `#ffb4a7` | texto + botón "Retry" |
| Feedback / éxito | `var(--accent)` (`.phone-feedback`) | texto ("Simulated bet.") |
| Destructivo | `#e5566f` | etiqueta explícita |

### Temas

El tema se elige con `?theme=` (`appThemes` en `mobile-app-data.ts`). **Ember es el predeterminado** y la referencia para todo diseño nuevo; Pearl y Jade solo cambian tokens.

| Tema | Fondo | Acento | Radio de panel | Rasgo |
| --- | --- | --- | --- | --- |
| Ember | `#080808` | `#ff9c78` | 24 px | vidrio cálido, tarjetas anchas, botones liquid metal |
| Pearl | `#080b0d` | `#e4edf4` | 18 px | plateado, filas compactas, detalle plegable |
| Jade | `#050e0a` | `#94e8c8` | 26 px | verde mineral, porcentajes grandes, botones outline |

---

## 4. Forma, espacio y superficies

- **Radios:** panel/tarjeta `--panel-radius` (24 px en Ember) · sheet 28 px · input de monto 16 px · campos y cajas de resumen 14–16 px · botones de opción 8 px · demás controles (botones, chips, pills) `999px`.
- **Espaciado:** base de 4 px. Separaciones habituales: 8 (chips), 10 (entre opciones), 12–16 (bloques internos), 18 (padding de tarjeta), 24 (padding de sheet).
- **Vidrio (`PhoneGlass`):** capas `backdrop` (blur 8 px, saturate 1.8), `tint` (`--surface`) y `rim` (`inset 0 1px 0 rgb(255 255 255 / .1)`). Sombra `--glass-shadow: 0 10px 30px #0004`.
- **Sheets:** `<dialog>` nativo, anclado abajo y separado 12 px de los bordes (`max(12px, env(safe-area-inset-bottom))`), con fondo difuminado (`::backdrop` `#0009` + blur 6 px).
- **Ancho máximo del contenido:** 940 px (`.phone-content > *`); en desktop el feed se centra.

---

## 5. Componentes

### Tarjeta de mercado (`UserMarketCard`)

Orden fijo, de arriba a abajo:

1. **Cabecera** (`MarketHead`): avatar del streamer (`StreamerAvatar`: foto de Twitch de 36 px con borde de vidrio; si no carga, la inicial) + `@canal` · código `#id` (si existe) · estado (`• Open`, `Closed`, `Betting open`, `Resolved`…).
2. **Pregunta** (`h2`, enlace al detalle). En los mercados automáticos de LoL la acompaña un `LolBadge` (ver abajo).
3. **Meta** (`.phone-market-meta`): `3,200 pts at stake` · `18 people`.
4. **Reparto** (`.phone-pool-split`): barra de 5 px, verde | rojo.
5. **Opciones** (`.phone-outcomes`): los mercados nuevos tienen siempre 2 (los anteriores con más se siguen mostrando). Grilla de 2 columnas con botones liquid metal; nombre + porcentaje y, si apostaste, `you bet 250 pts`.
   Si la opción tiene bounty, lleva encima el chip dorado (ver §6).
6. `children` (acciones de gestión del streamer).

La tarjeta entera es clickeable hacia el detalle; los botones internos frenan la propagación del click.

**Avatar del streamer:** `useStreamerAvatar` junta en un solo pedido los logins de la pantalla y llama a `GET /api/twitch/avatars?logins=a,b`. El server cachea 6 h y solo acepta imágenes de `static-cdn.jtvnw.net`. La imagen carga con `loading="lazy"` y `referrerPolicy="no-referrer"`. En vivo, el borde lleva el anillo de estado.

**Badge de LoL (`LolBadge`):** se detecta por el título de las plantillas automáticas (`lolMarketKind`). Es una baldosa de vidrio de 52 px con el icono del tipo (`/brand/lol/victory|kills|assists|defeat.webp`, de CommunityDragon) y un brillo por tipo. En mercados resueltos con campeón, el fondo es su retrato (`cdn.communitydragon.org`) y el icono queda en la esquina. Su `aria-label` dice tipo y campeón ("Victory · Kai'Sa").

### Sheet de acción (`Sheet`, `BetSheet`, `AmountField`)

Toda hoja usa `Sheet` (cabecera, cerrar de 44 px, `Escape` salvo mientras se envía; la × siempre cierra) y todo monto usa `AmountField` (monto grande, montos rápidos, saldo).

1. Cabecera: título (nombre de la opción o de la acción) + botón cerrar de 44 px.
2. Contexto en una línea (pregunta del mercado).
3. Campo de monto grande (`.phone-amount-label`): número en 28 px con la unidad a la derecha.
4. Montos rápidos (`.phone-quick`): 3 chips de 44 px; el activo lleva `aria-pressed="true"`.
5. *(si aplica)* Resumen (`dl`): qué ponés y qué pasa en cada resultado, con unidades.
6. Botón de confirmación a todo el ancho (50 px de alto) con `ArrowUpRight`.
7. Nota al pie en 11 px ("Sample · No transactions").

### Botones

| Tipo | Uso | Aspecto |
| --- | --- | --- |
| Primario liquid metal (`Button`, `tone`) | apostar, confirmar | cápsula con borde metálico animado del tono |
| Secundario | chips, "Retry", "Back" | `#ffffff08`, sin borde, cápsula |
| Contorno de acento | acción secundaria con color (p. ej. "Add" del incentivo) | borde al 45 % del color, fondo al 8 % |
| Icono | cerrar, buscar | círculo de 44 × 44 px |

Todos: mínimo **44 × 44 px**, estado `:focus-visible` con contorno de 2 px y `disabled` al 50 % de opacidad.

### Navegación

Header de vidrio con wordmark y saldo (`9,750 pts`); pestañas "My bets / My profile" con un indicador de 2 px en el color de acento. Debajo del buscador van las pestañas de feed ("Active / My bets"), con el mismo indicador.

**Juegos (`.phone-games`):** el juego de un mercado es la categoría de Twitch del canal al crearlo. El buscador encuentra por streamer, título, juego e iniciales del juego ("lol"). En "Active", una fila de chips de 44 px filtra por juego ("All games" primero, orden alfabético, "Other" al final) con la cantidad de mercados; el activo lleva `aria-pressed="true"` y borde de acento. Sin filtro, el feed se agrupa con un título por juego (`.phone-game-title`), así que nada depende de deslizar la fila. Si ningún mercado tiene juego, no hay chips ni títulos.

### Estados de lista (`LoadingState`, `EmptyState`, `ErrorState` en `components/list-state.tsx`)

- **Cargando una lista de mercados o apuestas:** `MarketSkeletons`, dos tarjetas con la forma de las reales y el texto "Loading markets…" en la primera.
- **Cargando otra pantalla:** `LoadingState`, `Loader2` girando + "Loading…" (`role="status"`), centrado.
- **En curso dentro de una pantalla usable:** `BusyNote`, una línea con `Loader2` de 14 px ("Confirming your bet…").
- **Movimiento:** siempre `ease-in-out` (giro 1–1,1 s, pulso de 900 ms, entrada de las tarjetas 280 ms). Con `prefers-reduced-motion` quedan la forma y el texto, quietos.
- "Vacío" solo aparece después de la primera respuesta del servidor, nunca mientras carga.
- **Vacío:** icono de 24 px + una frase + acción si corresponde (`.phone-empty`).
- **Error:** caja `.phone-error` con mensaje y "Retry" (`role="alert"`).

---

## 6. Incentivo de Byte (bounty)

En un mercado Byte USDC de 2 opciones, cada opción muestra el incentivo vigente que informa Byte, en USDC y sin meta. Una sola opción, la **respaldable**, tiene botón Add: la elige el streamer al crear el mercado y, en los automáticos, es la del logro positivo. Sin opción respaldable (mercados viejos, predicciones nativas de Twitch) se muestran los montos sin Add. El texto es neutral: no promete a quién paga Byte.

- **Ubicación:** chip dorado (`.phone-boost-chip`) colgado del borde superior de la opción que respalda, a todo su ancho. Es el mismo material liquid metal de los botones de opción, en tono `gold`. Resuelto o anulado, `IncentiveResult` lo reemplaza, siempre aparte de "Your result".
- **Contenido:** `⚡ +135 USDC · 9` (monto y backers). En la opción respaldable sin aportes y con el aporte habilitado: `⚡ Bounty available`, con fondo rayado para no depender solo del color. En botones angostos se ocultan primero la flecha y después el rayo; el monto nunca se corta.
- **Acción:** con el aporte habilitado, tocar el chip abre el sheet para agregar (`›` o `+`). Si no se puede agregar es solo informativo.
- **Mercado cerrado:** el chip se apaga (menos saturación, sin halo ni animación) y sigue legible.
- **Hoja de apuesta:** en la opción respaldable con el aporte habilitado, un bloque opcional "Also add a bounty to {opción}" (switch apagado por defecto) con montos rápidos dentro de la ventana de Byte. El bounty sale como su propia transacción después de la apuesta, y apuesta más bounty tienen que entrar en el saldo.
- **Accesibilidad:** el chip se ve de 30 px pero su área táctil (`::before`) llega a 44 px. Con Add, su `aria-label` nombra la opción ("Add USDC bounty to Yes"). Su descripción (`aria-describedby`) dice la regla completa: "{opción} bounty: 135 USDC from 9 backers · paid out by Byte if {opción} wins · refunded otherwise".
- **Sheet:** igual al de apuesta, en el color del incentivo y en USDC. Trae mínimo, máximo y plazo de Byte; aclara que no es una apuesta. Cerrado: "Bounties are closed for this market"; sin Byte: "Byte is unavailable. Nothing was charged."

---

## 7. Resolución y montos

Siempre se separa el **resultado del mercado** del **resultado personal**:

1. Ganador y perdedor, con texto e icono (`✓ Winner`, `✕ Lost`), no solo con color.
2. Lo personal: **apuesta**, **cobro total (incluye la apuesta recuperada)** y **ganancia o pérdida neta**, cada uno con su unidad (`+140 pts`, `−250 pts`).
3. El incentivo, si lo hay, va en un bloque aparte de las apuestas.

Signos: `+` para ganancia y `−` (signo menos tipográfico U+2212, no guion) para pérdida.

---

## 8. Accesibilidad y móvil

- Áreas táctiles de al menos 44 × 44 px; nada depende de hover ni de gestos ocultos.
- Safe areas: `env(safe-area-inset-*)` en sheets y en el contenido inferior.
- El teclado no debe tapar campos ni botones (OTP, montos): los sheets hacen scroll (`max-height: calc(100svh - 24px)`).
- No se asume una wallet inyectada en móvil: Phantom entra por deep link y los flujos gestionados (login, fondeo) no la requieren.
- Los sheets son `<dialog>`: Escape cierra y el foco vuelve al botón que los abrió.
- `prefers-reduced-motion: reduce` apaga animaciones y transiciones en `.phone-app` y `.phone-bet-sheet`.
- Contraste: el texto secundario no baja de `#8f8a86` sobre fondos oscuros.

---

## 9. Textos

- La UI de la app está **en inglés** ("Open", "pts at stake", "Confirm bet"). La documentación y los showcases internos, en español.
- Frases cortas, en sentence case, sin signos de exclamación salvo en el logo.
- Los ejemplos y showcases dicen que son ejemplos ("Sample · No transactions") y nunca ejecutan transacciones.

---

## 10. Hacer / no hacer

| Hacer | No hacer |
| --- | --- |
| Reusar `PhoneGlass`, `Button` y las clases `phone-*` | Crear tarjetas o botones con estilos propios |
| Un color de acento por tema + los tonos positive/negative | Sumar colores nuevos sin token (salvo uno por patrón, como el del incentivo) |
| Inter para todo; Space Grotesk solo para cifras grandes y el wordmark | Serif (Fraunces) u otras familias |
| Texto + icono + color para cada estado | Comunicar estado solo con color o animación |
| Validar a 360 y 320 px antes que en desktop | Diseñar primero para desktop o para el popup de la extensión |
