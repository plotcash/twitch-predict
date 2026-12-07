# Bots de la casa (`npm run house-bots`)

## Qué hacen y por qué

La creación automática de LoL abre tandas de 4 mercados Byte (win, kills, deaths, assists) con ventanas cortas. Si nadie apuesta, el mercado se cancela al cierre por pozo vacío y un viewer nunca ve uno abierto ni uno resuelto.

Dos bots, `a` y `b`, cada uno con su propia keypair, entran a Plot por la API como cualquier usuario (login de wallet) y apuestan en cada mercado abierto, cada uno en una opción distinta. Así el pozo tiene plata en los dos lados y el mercado se resuelve con la partida real.

- Es un proceso de larga vida en `src/house-bots/`, sin puertos. No escribe archivos.
- Solo corre contra devnet: al arrancar y en cada tanda verifica que `/api/plot/v1/config` diga `devnet` y que el genesis del RPC sea el de devnet. Si no, sale con código 78 y no se reinicia.
- El servidor garantiza una sola apuesta por bot y mercado (clave de idempotencia derivada del mercado y la wallet), así que un reinicio no apuesta dos veces.
- Monto: por defecto el `minBet` del mercado (0,1 USDC). No hay estrategia: la opción de cada bot sale de un hash del mercado.

## Qué mercados toma

Todos los mercados Byte USDC de LoL abiertos, tanto los del operador como los de un streamer con cuenta en Plot, con dos opciones y fuera del margen de cierre (`HOUSE_BOTS_CLOSE_MARGIN_SECONDS`).

**Aviso.** En los mercados de un streamer, el streamer cobra su comisión sobre el pozo de la casa y puede cerrarlos, resolverlos o cancelarlos a mano. Se acepta porque es USDC de devnet y porque filtrar esos mercados dejaría vacíos justamente los canales registrados.

## Crear las keypairs

En una máquina con `solana-keygen`:

```sh
solana-keygen new --no-bip39-passphrase -o house-bot-a.json
solana-keygen new --no-bip39-passphrase -o house-bot-b.json
chmod 600 house-bot-a.json house-bot-b.json
solana-keygen pubkey house-bot-a.json
solana-keygen pubkey house-bot-b.json
```

Anotá las dos wallets (las públicas). Las dos tienen que ser distintas. El proceso rechaza un archivo con permisos de grupo u otros: tiene que quedar con `chmod 600`. Las keypairs no se commitean ni se pegan en issues o PRs.

## Fondear en devnet

Cada wallet necesita:

- **SOL devnet**, para fees y rent: unos 0,1 SOL con `solana airdrop 0.1 <wallet> --url devnet` o un faucet de devnet. Debajo de `HOUSE_BOTS_MIN_SOL_LAMPORTS` (0,01 SOL por defecto) el bot no apuesta.
- **USDC devnet de Circle**, en `https://faucet.circle.com` (red Solana Devnet, pegando la wallet).

Cuánto alcanza: con el monto por defecto cada bot pone 0,1 USDC por mercado, o sea 0,4 USDC por tanda de 4 mercados. Como los dos bots van a opciones opuestas, en cada mercado el que gana se lleva lo que puso el otro, menos la comisión, así que la pareja solo pierde comisiones; pero cada bot necesita tener disponible el monto de la tanda mientras los mercados están abiertos. No hay recarga automática: el bot solo avisa (ver "Operar").

## Correr a mano

Desde un checkout del repo con `npm ci`:

```sh
HOUSE_BOTS_API_URL=https://plot.cash \
HOUSE_BOTS_RPC_URL=https://api.devnet.solana.com \
HOUSE_BOTS_KEYPAIR_A_FILE=$HOME/.config/plot-house-bots/house-bot-a.json \
HOUSE_BOTS_KEYPAIR_B_FILE=$HOME/.config/plot-house-bots/house-bot-b.json \
npm run house-bots
```

Variables (también en `deploy/house-bots/env.example`):

| Variable | Obligatoria | Defecto | Regla |
| --- | --- | --- | --- |
| `HOUSE_BOTS_API_URL` | sí | — | `https://`, salvo `http://localhost` o `http://127.0.0.1`; sin path |
| `HOUSE_BOTS_RPC_URL` | sí | — | RPC de Solana; el genesis tiene que ser el de devnet |
| `HOUSE_BOTS_KEYPAIR_A_FILE` | sí | — | keypair de `solana-keygen`, `chmod 600` |
| `HOUSE_BOTS_KEYPAIR_B_FILE` | sí | — | ídem, wallet distinta de la de A |
| `HOUSE_BOTS_AMOUNT` | no | `minBet` del mercado | entero > 0, en unidades base de USDC (100000 = 0,1 USDC) |
| `HOUSE_BOTS_POLL_SECONDS` | no | 15 | entero; menos de 15 se sube a 15 |
| `HOUSE_BOTS_CLOSE_MARGIN_SECONDS` | no | 20 | entero; menos de 16 se sube a 16 |
| `HOUSE_BOTS_MIN_SOL_LAMPORTS` | no | 10000000 | entero ≥ 0 |
| `HOUSE_BOTS_AUTH_ORIGIN` | no | origen de `HOUSE_BOTS_API_URL` | mismas reglas que `HOUSE_BOTS_API_URL`; el `AUTH_ORIGIN` del servidor. En producción no hace falta |

Con una variable mal, el proceso loguea `house_bots_config_error` con el nombre de la variable (nunca su contenido) y sale con 78. Se para con Ctrl+C (sale con 0).

## Desplegar en PVE como `meeting`

Va en PVE, como servicio de usuario de `meeting`. Nada se despliega en OVH. No hace falta `tailscale serve`: no hay puerto.

1. Crear y fondear las keypairs (secciones anteriores).
2. Como `meeting`, clonar el repo en `~/plot-house-bots` con checkout de `main` y correr `npm ci`.
   Hace falta Node 24 (el lockfile es de npm 11; con Node 22 `npm ci` falla). Si el `node` del `PATH` de la unit (`~/.local/bin`, `/usr/local/bin`, `/usr/bin`) no es 24, después del paso 5 agregá un override:
   ```sh
   mkdir -p ~/.config/systemd/user/plot-house-bots.service.d
   printf '[Service]\nEnvironment=PATH=%%h/.nvm/versions/node/v24.22.1/bin:/usr/local/bin:/usr/bin:/bin\n' > ~/.config/systemd/user/plot-house-bots.service.d/node.conf
   systemctl --user daemon-reload
   ```
3. Config y secretos:
   ```sh
   mkdir -p ~/.config/plot-house-bots && chmod 700 ~/.config/plot-house-bots
   # copiar house-bot-a.json y house-bot-b.json ahí
   chmod 600 ~/.config/plot-house-bots/house-bot-*.json
   cp ~/plot-house-bots/deploy/house-bots/env.example ~/.config/plot-house-bots/env
   chmod 600 ~/.config/plot-house-bots/env
   ```
   Completar `~/.config/plot-house-bots/env`.
4. Una vez, como root si hace falta: `loginctl enable-linger meeting`, para que el servicio corra sin sesión abierta.
5. Instalar y arrancar:
   ```sh
   cd ~/plot-house-bots
   install -Dm644 deploy/house-bots/plot-house-bots.service ~/.config/systemd/user/plot-house-bots.service
   systemctl --user daemon-reload
   systemctl --user enable --now plot-house-bots
   ```
6. Verificar con `journalctl --user -u plot-house-bots -f`: tiene que aparecer `house_bots_started` y, en la próxima tanda de LoL, dos `house_bot_bet` con `kind:"placed"` por mercado.
7. Actualizar: `cd ~/plot-house-bots && git pull && npm ci && systemctl --user restart plot-house-bots`.

La unit reinicia el proceso si falla (`Restart=on-failure`, cada 30 s), salvo con código 78 (`RestartPreventExitStatus=78`): una config inválida o una red que no es devnet no se reintenta.

## Operar

Logs: `journalctl --user -u plot-house-bots` (con `-f` para seguirlos). Cada línea es un JSON con `ts` y `event`:

| `event` | Qué significa |
| --- | --- |
| `house_bots_started` | arrancó; trae las wallets públicas, la API y la config |
| `house_bots_config_error` | variable inválida (`variable`, `reason`); sale con 78 |
| `house_bots_refused` | la API o el RPC no son devnet (`reason: network` o `genesis`); sale con 78 |
| `house_bots_unavailable` | la API o el RPC no responden (`reason`, `step`); se saltea la tanda y sigue. Una vez por corte |
| `house_bot_skip` | un mercado queda afuera por límites (`reason: limit`) |
| `house_bot_bet` | resultado de un bot en un mercado: `kind` `placed`, `already_placed` o `failed` con `reason` |
| `house_bots_stopped` | salió (`code`) |
| `house_bots_crashed` | excepción inesperada; sale con 1 y systemd lo reinicia |

Cada causa se loguea una vez por bot y mercado. Nunca se loguean claves, tokens ni transacciones.

Antes de firmar el login, cada bot comprueba que el `message` del challenge sea exactamente el mensaje SIWS de Plot para su wallet, con `URI` igual a `HOUSE_BOTS_AUTH_ORIGIN` (por defecto, el origen de la API), y que no esté vencido. Si no, no firma nada y la apuesta termina como `api_unavailable` con `detail: unexpected challenge`; se reintenta en la próxima tanda. Si se repite contra un Plot local o de pruebas, poné en `HOUSE_BOTS_AUTH_ORIGIN` el `AUTH_ORIGIN` de ese servidor.

Un 429 de la API (límite de pedidos) también es `api_unavailable`: el bot espera a la próxima tanda, no reintenta dentro de la misma.

- **`insufficient_usdc` o `insufficient_sol`** (en `house_bot_bet`, con `detail` `have=… need=…`): la wallet de ese bot se quedó sin fondos. El otro bot sigue apostando. Fondear la wallet (sección "Fondear en devnet"); el proceso lo toma en la próxima tanda, sin reiniciar.
- **`house_bots_refused`**: el servicio queda parado a propósito. Revisar `HOUSE_BOTS_API_URL` y `HOUSE_BOTS_RPC_URL` en `~/.config/plot-house-bots/env` (tienen que apuntar a un Plot y un RPC de devnet), corregir y `systemctl --user restart plot-house-bots`.
- **`house_bots_config_error`**: corregir la variable que nombra el log (permisos de la keypair, wallet repetida, URL, entero) y reiniciar.

## Analytics

En el API, `PLOT_HOUSE_BOT_WALLETS=<wallet a>,<wallet b>` (opcional) excluye esas wallets del evento `bet_placed` de analytics. Hoy no cambia nada en Byte: las apuestas Byte todavía no emiten `bet_placed`, así que la variable recién tiene efecto cuando se cablee ese evento para Byte. Configurarla es un paso manual opcional en el entorno del API.
