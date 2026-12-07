# Review 1 (factory-reviewer, opus) — base origin/main 0c441c3

Sin bloqueantes. 4 menores + 1 simplificación; se arreglan todos (baratos y el live suite solo lo corre el dueño).

1. `tests/live/session.ts:117-118`, `byte-live.live.ts:37-39`: el mensaje de CA-8 (`venue is null`) es inalcanzable: sin `pm_…` la consola muestra `Creating` y `createMarket` falla antes por `Bets open`; un Byte sin vincular hace fallar al spec PLOT en vez de saltearlo. Arreglo: `createMarket` espera solo a que el mercado aparezca en `/markets`; después `providerSkip`; Byte espera `venue` 90 s con mensaje CA-8; PLOT espera `chainStatus==='open'`/`Bets open`.
2. `byte-live.live.ts:177-184,202-204,97-107`: recarga en B rompe la comparación de saldo. Arreglo: `betOnYes` informa la recarga y B suma la diferencia a `before`.
3. `byte-live.live.ts:77,96`: errores visibles del sheet (bounty `open:false`, límites de apuesta) no fallan con su texto (CA-11). Arreglo: antes de cada submit, si hay `[role="alert"]` en el sheet, lanzar su texto; timeout corto al click.
4. `byte-config.ts:121`: un symlink a un archivo del repo saltea el rechazo. Arreglo: `realpathSync` del archivo (si existe) y de `repoRoot`.
5. Simplificación: tras 1, el paso `the market is linked to Byte` es la única espera de `venue`.

CA-1..CA-23 cumplidos salvo CA-8 y CA-11 parciales (puntos 1 y 3). typecheck, lint, 34/34 unit, `--list` OK.
