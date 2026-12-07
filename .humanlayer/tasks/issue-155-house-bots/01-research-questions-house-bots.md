---
type: research-questions
issue: 155
---

# Research questions

## A. Autenticación por wallet y sesión
1. ¿Cómo funcionan `POST /api/auth/challenge` y `POST /api/auth/verify`? Formato del request, mensaje a firmar, codificación de la firma, qué devuelven (cookie, token, header), cuánto dura la sesión y qué responde el API cuando la sesión venció. ¿Hay un cliente existente (script, test, extensión) que haga este login con un keypair?

## B. Feed público y forma de los mercados
2. ¿Qué devuelve `GET /api/plot/v1/markets` (y `GET /api/plot/v1/config`)? Campos de cada mercado: `providerId`, `operatorManaged`, `gameName`, `chainStatus`, `twitchStatus`, `closesAt`, opciones/outcomes, `minBet`/`maxBet` y límites, cómo se identifica el provider USDC (Byte) y la red (devnet/mainnet). ¿Paginación, auth, rate limits?
3. ¿Cómo crea `src/cloud/lol-creation.ts` los mercados Byte (qué campos quedan, qué estados atraviesan y cuándo) y cómo los cierra/cancela la reconciliación (`closedEmpty`, `oneSided` en `src/cloud/plot/twitch.ts`)?

## C. Flujo de apuesta managed-intents con fee payer propio
4. ¿Cómo funcionan `POST /api/plot/v1/providers/:providerId/managed-intents`, `/broadcast` y `/submit` (`src/cloud/provider-router.ts`, `src/markets/byte-provider.ts`, CA-14)? Request/response de cada paso, qué instrucción preparada se devuelve y en qué formato, qué valida el preflight, cómo se maneja la idempotencia (clave, conflictos, respuesta repetida), vencimiento del intent, y qué errores con qué códigos devuelve (vencida, preflight rechazado, saldo insuficiente, mercado cerrado).
5. ¿Cómo arma y firma `scripts/byte-devnet-evidence.ts` una transacción con keypair en devnet? Qué librerías Solana usa el repo (`@solana/web3.js`, `@solana/kit`…), cómo carga el keypair (formato de archivo), qué RPC usa, cómo se consultan saldos de SOL y USDC devnet (mint de Circle). ¿Qué límites de apuesta impone `src/markets/byte/program.ts`?

## D. Analytics, procesos y despliegue
6. ¿Cómo registra `src/cloud/plot/operation-analytics.ts` el evento `bet_placed`, de dónde saca la wallet y cómo lee configuración por variable de entorno el resto de `src/cloud`?
7. ¿Qué procesos independientes existen hoy (API, worker, otros scripts de larga vida), cómo se empaquetan y arrancan (`package.json` scripts, `Dockerfile`, `deploy/`, unidades systemd), cómo se loguea estructurado (logger existente) y cómo se escriben tests unitarios con fetch/RPC falsos (`node --test`, `tsx`, helpers)?

## Key Context Pointers
- `src/cloud/lol-creation.ts`, `src/cloud/lol-resolution.ts`, `src/cloud/plot/twitch.ts:113`
- `src/markets/byte-provider.ts` (broadcast, CA-14), `src/cloud/provider-router.ts:81-87`
- `src/markets/byte/program.ts`, `scripts/byte-devnet-evidence.ts`
- `src/cloud/plot/operation-analytics.ts`
- `deploy/`, `docs/`, `package.json`, `AGENTS.md`, `docs/issue-workflow.md`
