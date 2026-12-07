# Progreso issue #133
- Tamaño: completo (complexity:medium). Sin bloqueos abiertos (#128 mergeado). Autor = dueño.
- Modelos: research sonnet · diseño opus · impl sonnet · review opus · tests sonnet
- [x] 0 Preparar (npm ci, ticket.md)
- [x] 1 Research: 02-research-arranque.md, 02-research-crossmint.md, 02-research-tests-medicion.md
- [x] 2a Diseño: 03-design-discussion (sin preguntas abiertas)
- [x] 2b Specs 04, 05, 06 (CA1-CA9 con test y tarea)
- [ ] 3 Implementación: T1->T2->T3->T6->T8 (impl 1), T4,T5,T7 (impl 2), T9 al final. Tareas hechas y commiteadas: T1-T8 + arreglos del review 1 (5 menores; JS estáticos 15->11 sin sesión, 30->24 con sesión; hallazgo 6 queda documentado: /api/plot/v1/config se pide 2 veces, ya pasaba en main, interior de plot-market-panel fuera de alcance). Falta: recalcular presupuesto (bajó requests), T9, re-review, tests (5), PR. public/mobile-app.js es salida de build trackeada: no commitear.
- Review 2: sin bloqueantes salvo CA8 appSession (requests 41 vs 37 antes, bytes 681 vs 741 KB). Se probaron 2 variantes (mobile-panels con market panel; import estático): ninguna baja los 24 JS con sesión; el reagrupado real es de scripts/build.ts (fuera de alcance). Decisión: aceptar y justificar en la PR. appAnon 33->24 req, 741->308 KB.
- [ ] 5 Tests (tester) · [ ] 7 PR
