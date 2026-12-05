# Progreso #113

| Etapa | Estado | Resultado |
|---|---|---|
| 0 Preparar | hecho | ticket.md, npm ci |
| 1 Research | hecho | 01/02: el OTP corre dentro de sendTransaction(prepareOnly) antes de crear la tx; el blockhash se arma antes (≈64 s viejo). Intent TTL 5 min no vence. |
| 2 Diseño | hecho | Q1: reintento único con blockhash nuevo; Q2: evidencia inferida + live post-merge. Specs 04/05/06 (T1–T5). |
| 3 Implementación | hecho | T1–T4 commiteadas (T5 = verificación + PR). |
| 4 Review | hecho | Sin bloqueantes; 2 menores de tests arreglados. |
| 5 Tests | hecho | typecheck/lint/build ok; unit 288 pass / 0 fail / 2 skip; Playwright 104 pass / 1 skip. |
| 7 PR | hecho | PR #115. Post-merge: unit 288/0/2; Playwright 103 + 1 flake ajeno (phantom-mobile-deeplink, 25/25 al repetir). |

| 7b E2E | hecho | Pedido del usuario: E2E `a first bet whose new-device code outlives the blockhash is placed without Retry` con el crossmintWallet real sobre un SDK falso (pasa; falla con el adaptador anterior mostrando el error del issue). Crossmint real no se puede correr desde la sandbox. |

Próximo paso: esperar CI y OK del usuario (merge:ok solo con su OK).
