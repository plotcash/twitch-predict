# Progreso issue #132

| Etapa | Resultado |
|---|---|
| 0 Preparar | ok: autor ram4-dev, sin bloqueos (#129 cerrado), `npm ci` ok |
| 1 Research | ok: 02-research-account-read.md + 02a–02d |
| 2 Diseño | ok: 03-design-discussion, sin preguntas abiertas |
| 2b Specs | ok: 04, 05, 06 (9 tareas; grupo A acoplado T-1,2,4,5,6,8,9; T-3 y T-7 independientes) |
| 3 Implementación | ok: T-1..T-9 commiteadas |
| 4 Review | sin bloqueantes; 2 menores arreglados en 6746376 |
| 5 Tests | ok: lint, build, unit 677/0 fail, E2E 211 pass; flake previo de `loading.e2e.ts` (también en main) arreglado en ab29d45 |
| 7 PR | merge de origin/main ok; abriendo PR |
| T-1 Medir antes | ok: `medicion-antes.md` (803e1ee). N=200: 202 SQL/pedido, 5 getMultipleAccounts, 401 cuentas; p50 230 ms (RPC 0) / 667 ms (RPC 100 ms) |
| T-2 Identidad por índice | ok: migración 027, `market-queries.ts`, autorización con 1 consulta indexada |
| T-4 Descubrimiento PLOT | ok: `getProgramAccounts` por owner, sin vuelta al historial |
| T-5 Router sin historial | ok. Desvío: CA-5 dice que una sesión sin wallet responde 403 "igual que hoy", pero hoy el catch del router responde 503 (solo mapea SessionError→401 y ZodError→400). Se mantuvo 503 (§2.4: errores sin cambios) y el test lo afirma así |
| T-6 Reconcile Byte acotado + job | ok: ≤3 por lectura, ≤1,5 s; loop `byte-intent-worker` |
| T-8 E2E demo | ok: `tests/account-read.e2e.ts`, capturas `test-results/issue/account-read-{360,320}.png` |
| T-9 Medir después + verificación | ok: typecheck, lint, build; `npm test` 655 pass / 0 fail / 2 skip; `playwright test` 193 pass / 1 skip |

### Medición para la PR (CA-13)
Comando: `bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30`

Antes (803e1ee):

| Markets | RPC ms | p50 ms | p95 ms | max ms | SQL/req | SQL ms/req | getMultipleAccounts/req | getProgramAccounts/req | getAccountInfo/req | Accounts read/req |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 | 0 | 133.6 | 179.0 | 282.7 | 102.0 | 701.2 | 3.0 | 0.0 | 0.0 | 201.0 |
| 100 | 100 | 440.5 | 465.1 | 472.2 | 102.0 | 705.8 | 3.0 | 0.0 | 0.0 | 201.0 |
| 200 | 0 | 230.3 | 271.2 | 356.8 | 202.0 | 1758.0 | 5.0 | 0.0 | 0.0 | 401.0 |
| 200 | 100 | 667.2 | 697.6 | 723.6 | 202.0 | 1949.9 | 5.0 | 0.0 | 0.0 | 401.0 |

Después:

| Markets | RPC ms | p50 ms | p95 ms | max ms | SQL/req | SQL ms/req | getMultipleAccounts/req | getProgramAccounts/req | getAccountInfo/req | Accounts read/req |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 | 0 | 6.9 | 9.3 | 9.3 | 2.0 | 2.4 | 1.0 | 1.0 | 0.0 | 5.0 |
| 100 | 100 | 207.1 | 210.4 | 211.7 | 2.0 | 3.0 | 1.0 | 1.0 | 0.0 | 5.0 |
| 200 | 0 | 7.5 | 9.4 | 14.2 | 2.0 | 2.7 | 1.0 | 1.0 | 0.0 | 5.0 |
| 200 | 100 | 209.1 | 213.7 | 214.6 | 2.0 | 3.3 | 1.0 | 1.0 | 0.0 | 5.0 |

Con N=200 coincide con §8: 2 SQL por pedido (sesión + 1 de mercados), 1 `getProgramAccounts` + 1 `getMultipleAccounts` de 3 claves (antes 202 SQL y 5 lotes, 401 cuentas).

En plot.cash (opcional, lo corre el dueño antes y después del deploy):
`for i in $(seq 20); do curl -s -o /dev/null -w '%{time_total}\n' -H "Authorization: Bearer $TOKEN" https://plot.cash/api/plot/v1/account; done`


Próximo: PR, encolar con `gh pr merge --merge --auto`, mirar CI.
