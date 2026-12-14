# Preview del hackathon CoinGecko

Un entorno público que sirve el head de `origin/coingecko` en una VPS nuestra (ovh-agents), aislado de plot.cash. Lo arman los archivos de [`deploy/preview/`](../../deploy/preview/). Nada de esto corre en la VM de producción ni usa sus secretos.

| | Preview | Producción |
|---|---|---|
| Código | `origin/coingecko`, construido en la VPS | `main`, imágenes de `release.yml` |
| Base | Postgres propio en Docker (`plot_preview` y `plot_preview_sponsor`) | la de producción |
| Namespace | `coingecko-preview` | el de producción |
| Programa PLOT | instancia propia en devnet, con program id, mint y autoridades generadas para el preview | la de producción |
| Provider | `solana-devnet`; las keys de Byte vacías | el que configure producción |
| Flag | `PLOT_TRADING_ENABLED=true` | apagado (por defecto) |

## Cómo funciona

- [`compose.yml`](../../deploy/preview/compose.yml): `postgres`, `plot-api`, `plot-worker` y `plot-web`, con las mismas imágenes que el `Dockerfile` de producción, construidas en la VPS. La web escucha solo en `127.0.0.1:8380`. El perfil `domain` suma un Caddy que pide el certificado si el preview tiene subdominio propio (`PREVIEW_DOMAIN`). **En ovh-agents no se puede usar:** Caddy necesita el 443 y ahí ya lo ocupa tailscaled; el compose no levantaría y el release quedaría marcado como fallido. Sirve solo en una VPS con el 443 libre.
- **Qué viene de la branch y qué no.** De `coingecko` solo sale el código de la app, que se construye dentro de las imágenes. El timer corre como root, así que el script, el `compose.yml` y lo que monta salen de una copia instalada y de root (`/usr/local/bin/plot-preview-deploy.sh` y `/opt/plot-preview/kit/`), nunca del checkout: un push a la branch no puede cambiar qué monta Docker ni qué corre root. Esa copia solo cambia cuando alguien corre [`install.sh`](../../deploy/preview/install.sh) a mano desde un checkout revisado.
- HTTPS: sin subdominio, Tailscale Funnel publica `127.0.0.1:8380` en `https://ovh-agents.<tailnet>.ts.net:8443` (el 443 de esa máquina ya lo usa otro servicio, solo dentro de la tailnet).
- [`preview-deploy.sh`](../../deploy/preview/preview-deploy.sh), cada 2 minutos desde `plot-preview-deploy.timer`: hace fetch de la branch, construye las dos imágenes con `RELEASE_SHA`, levanta el compose y comprueba que `/release.json` diga el commit nuevo y que `/api/health` responda `ok`. Si falla, vuelve al commit anterior y no reintenta hasta que la branch se mueva. `--check` muestra qué haría.
- Disco (ovh es la máquina compartida de los agentes): después de cada deploy, exitoso o no, se borran las imágenes del preview salvo las del release actual y el anterior, y el cache de build queda topeado en 5 GB (`docker builder prune --max-used-space 5gb`). Si quedan menos de 5 GB libres (`PREVIEW_MIN_FREE_GB`), primero limpia y, si no alcanza, no construye y reintenta en la próxima vuelta. El recibo borra su imagen de build al terminar. Docker se instaló en ovh solo para el preview.
- El commit que sirve el preview está en `https://<preview>/release.json`.
- Secretos: `/etc/plot-preview/preview.env` y `postgres.env` (root, modo 600; el script se niega a correr si no) y las keys en `/etc/plot-preview/keys` (modo 600). Los nombres de las variables están en [`preview.env.example`](../../deploy/preview/preview.env.example).

## Instalación (una vez, como root en la VPS)

```sh
apt-get install -y docker.io docker-compose-v2 docker-buildx jq
git clone https://github.com/plotcash/twitch-predict.git /opt/plot-preview/src
mkdir -m 700 -p /etc/plot-preview
# postgres.env (POSTGRES_PASSWORD) y preview.env (ver preview.env.example), los dos en modo 600.

# Programa PLOT propio en devnet, con Agave (solana, cargo-build-sbf) en el PATH:
# bootstrap-program.sh se corre a mano, una vez, desde un checkout revisado (no lo usa el timer).
deploy/preview/bootstrap-program.sh keys                    # genera las keys y muestra solo las direcciones
deploy/preview/bootstrap-program.sh build <program id> out  # como un usuario con cargo-build-sbf
# Cargar SOL de devnet en la dirección `admin` (el faucet RPC de devnet está cerrado: https://faucet.solana.com).
deploy/preview/bootstrap-program.sh deploy out/plot.so      # deploy, config, mint y fondos de las autoridades
deploy/preview/bootstrap-program.sh env                     # escribe program, mint, digest y autoridades en preview.env

deploy/preview/install.sh                                   # kit de root: script, units, compose y recibo
systemctl enable --now plot-preview-deploy.timer
tailscale funnel --bg --https=8443 http://127.0.0.1:8380
```

`/etc/plot-preview/deploy.env` es opcional: `PLOT_PREVIEW_BRANCH` (por defecto `coingecko`) y `PREVIEW_DOMAIN`.

## Operación

- Estado: `systemctl status plot-preview-deploy.timer`, `journalctl -u plot-preview-deploy -n 50` y `docker compose -p plot-preview ps`.
- Redeploy del mismo commit: `FORCE=1 /usr/local/bin/plot-preview-deploy.sh`.
- Logs de la app: `docker logs plot-preview-plot-api-1` (o `-plot-worker-1`).
- Cambios al kit (`deploy/preview/`): después del merge, revisar el diff y correr `deploy/preview/install.sh` desde ese checkout. Sin eso, el timer sigue con la copia instalada.
- Recibo de punta a punta: `plot-preview-receipt.sh` crea a mano un mercado en el namespace del preview, dos viewers de prueba compran PLOT con SOL de devnet por la API y apuestan 600 y 400 a lados opuestos, el mercado se resuelve y el worker del preview lo liquida y le paga al ganador (960). Comprueba los cuatro saldos de la corrida (alice 1360, bob 600, 20 al streamer y 20 más en la tesorería) e imprime un JSON con links al explorer de devnet y sin secretos. Usa la key `admin` para fondear a los viewers (unos 0.04 SOL por corrida) y corre código de la app del commit servido: es una key de devnet del preview, nunca de producción.
- Apagar: `systemctl disable --now plot-preview-deploy.timer && docker compose -p plot-preview down` y `tailscale funnel --https=8443 off`.

## Twitch

El preview funciona sin Twitch: los mercados se crean a mano (como el recibo) o desde el modo operador. Para el login con Twitch, el bot y EventSub hace falta una app propia en https://dev.twitch.tv/console/apps:

- Nombre: `Plot CoinGecko Preview` (o parecido, tiene que ser único).
- OAuth Redirect URLs: `https://<preview>/auth/twitch/callback` y `https://<preview>/auth/twitch/bot/callback`.
- Categoría: Website Integration. Client type: Confidential.
- Variables en `preview.env`: `TWITCH_CLIENT_ID` y `TWITCH_CLIENT_SECRET`. `PLOT_TWITCH_EVENTSUB_SECRET` ya está generado en la VPS. EventSub llama a `https://<preview>/api/plot/v1/twitch/eventsub`.
- Bot de chat: Twitch solo acepta webhooks de EventSub en el puerto 443, y el preview está en `:8443`. `TWITCH_BOT_WEBHOOK_ORIGIN` en `preview.env` le da al bot otro origen HTTPS en el 443 solo para `/api/twitch/bot/webhook`. En ovh-agents el 443 de Tailscale ya está ocupado, así que lo publica instabox-t3-agents: Funnel 443 sirve solo ese path y lo manda a un relay Caddy que escucha en loopback (contenedor `plot-webhook-relay`, config en `/etc/plot-webhook-relay/Caddyfile`), que a su vez reenvía a `https://ovh-agents.<tailnet>.ts.net:8443`. tailscaled no puede hacer de proxy directo hacia otro nodo de la tailnet: esa conexión se cuelga. Valor: `TWITCH_BOT_WEBHOOK_ORIGIN=https://instabox-t3-agents.<tailnet>.ts.net`. Apagar: `tailscale funnel --https=443 off` y `docker rm -f plot-webhook-relay` en instabox.

## CoinGecko

`COINGECKO_API_KEY` y `COINGECKO_API_PLAN` (`demo` con la key Demo; `pro` con la Analyst del hackathon) van solo en `preview.env`. Después de cambiarlas: `FORCE=1 /usr/local/bin/plot-preview-deploy.sh`.

Mientras no haya key: `COINGECKO_API_PLAN=public`, sin `COINGECKO_API_KEY` (si está, se ignora). Usa la API pública sin key: `api.coingecko.com` sin header de key para coins y `api.geckoterminal.com/api/v2` para los datos on-chain, porque los endpoints `/onchain` de CoinGecko piden key. Tiene el mismo cache, backoff y sanitizado, y por defecto 10 llamadas por minuto (`COINGECKO_RPM` lo cambia). La API pública comparte el límite con todos los anónimos: si devuelve 429, el cliente espera el `Retry-After`. Con la key, volver a `demo` o `pro`. Sin key y sin `public`, todo responde `not_configured`, como siempre.

## Operador de trading

`PLOT_LOL_OPERATOR_PASSWORD` va solo en `preview.env`, sin valor en el repo. Es la contraseña de `/operador/trading` y de las rutas `/api/trading/operator/*`, que registran los canales de trading (activo, plantillas y apertura automática). Sin ella esas rutas responden 401 y no hay forma de dar de alta un canal desde el operador. Después de cambiarla: `FORCE=1 /usr/local/bin/plot-preview-deploy.sh`.

Los mercados automáticos (#182) se describen en [trading-markets.md](trading-markets.md).
