# Progreso #113

| Etapa | Estado | Resultado |
|---|---|---|
| 0 Preparar | hecho | ticket.md, npm ci |
| 1 Research | hecho | 01/02: el OTP corre dentro de sendTransaction(prepareOnly) antes de crear la tx; el blockhash se arma antes (≈64 s viejo). Intent TTL 5 min no vence. |
| 2 Diseño | hecho | Q1: reintento único con blockhash nuevo; Q2: evidencia inferida + live post-merge. Specs 04/05/06 (T1–T5). |
| 3 Implementación | en curso | |

Próximo paso: T1 ∥ T3, después T2 ∥ T4.
