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

- [`compose.yml`](../../deploy/preview/compose.yml): `postgres`, `plot-api`, `plot-worker` y `plot-web`, con las mismas imágenes que el `Dockerfile` de producción, construidas en la VPS. La web escucha solo en `127.0.0.1:8380`. El perfil `domain` suma un Caddy que pide el certificado si el preview tiene subdominio propio (`PREVIEW_DOMAIN`).
- HTTPS: sin subdominio, Tailscale Funnel publica `127.0.0.1:8380` en `https://ovh-agents.<tailnet>.ts.net:8443` (el 443 de esa máquina ya lo usa otro servicio, solo dentro de la tailnet).
- [`preview-deploy.sh`](../../deploy/preview/preview-deploy.sh), cada 2 minutos desde `plot-preview-deploy.timer`: hace fetch de la branch, construye las dos imágenes con `RELEASE_SHA`, levanta el compose y comprueba que `/release.json` diga el commit nuevo y que `/api/health` responda `ok`. Si falla, vuelve al commit anterior y no reintenta hasta que la branch se mueva. `--check` muestra qué haría.
- El commit que sirve el preview está en `https://<preview>/release.json`.
- Secretos: `/etc/plot-preview/preview.env` y `postgres.env` (root, modo 600; el script se niega a correr si no) y las keys en `/etc/plot-preview/keys` (modo 600). Los nombres de las variables están en [`preview.env.example`](../../deploy/preview/preview.env.example).

## Instalación (una vez, como root en la VPS)

```sh
apt-get install -y docker.io docker-compose-v2 docker-buildx jq
git clone https://github.com/plotcash/twitch-predict.git /opt/plot-preview/src
mkdir -m 700 -p /etc/plot-preview
# postgres.env (POSTGRES_PASSWORD) y preview.env (ver preview.env.example), los dos en modo 600.

# Programa PLOT propio en devnet, con Agave (solana, cargo-build-sbf) en el PATH:
deploy/preview/bootstrap-program.sh keys                    # genera las keys y muestra solo las direcciones
deploy/preview/bootstrap-program.sh build <program id> out  # como un usuario con cargo-build-sbf
# Cargar SOL de devnet en la dirección `admin` (el faucet RPC de devnet está cerrado: https://faucet.solana.com).
deploy/preview/bootstrap-program.sh deploy out/plot.so      # deploy, config, mint y fondos de las autoridades
deploy/preview/bootstrap-program.sh env                     # escribe program, mint, digest y autoridades en preview.env

install -m 755 deploy/preview/preview-deploy.sh /usr/local/bin/plot-preview-deploy.sh
install -m 644 deploy/preview/plot-preview-deploy.{service,timer} /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now plot-preview-deploy.timer
tailscale funnel --bg --https=8443 http://127.0.0.1:8380
```

`/etc/plot-preview/deploy.env` es opcional: `PLOT_PREVIEW_BRANCH` (por defecto `coingecko`) y `PREVIEW_DOMAIN`.

## Operación

- Estado: `systemctl status plot-preview-deploy.timer`, `journalctl -u plot-preview-deploy -n 50` y `docker compose -p plot-preview ps`.
- Redeploy del mismo commit: `FORCE=1 /usr/local/bin/plot-preview-deploy.sh`.
- Logs de la app: `docker logs plot-preview-plot-api-1` (o `-plot-worker-1`).
- Recibo de punta a punta: `deploy/preview/receipt.sh` crea a mano un mercado en el namespace del preview, dos viewers de prueba compran PLOT con SOL de devnet por la API y apuestan 600 y 400 a lados opuestos, el mercado se resuelve y el worker del preview lo liquida y le paga al ganador (960). Imprime un JSON con links al explorer de devnet y sin secretos.
- Apagar: `systemctl disable --now plot-preview-deploy.timer && docker compose -p plot-preview down` y `tailscale funnel --https=8443 off`.

## Twitch

El preview funciona sin Twitch: los mercados se crean a mano (como el recibo) o desde el modo operador. Para el login con Twitch, el bot y EventSub hace falta una app propia en https://dev.twitch.tv/console/apps:

- Nombre: `Plot CoinGecko Preview` (o parecido, tiene que ser único).
- OAuth Redirect URLs: `https://<preview>/auth/twitch/callback` y `https://<preview>/auth/twitch/bot/callback`.
- Categoría: Website Integration. Client type: Confidential.
- Variables en `preview.env`: `TWITCH_CLIENT_ID` y `TWITCH_CLIENT_SECRET`. `PLOT_TWITCH_EVENTSUB_SECRET` ya está generado en la VPS. EventSub llama a `https://<preview>/api/plot/v1/twitch/eventsub`.

## CoinGecko

`COINGECKO_API_KEY` y `COINGECKO_API_PLAN` (`demo` con la key Demo; `pro` con la Analyst del hackathon) van solo en `preview.env`. Después de cambiarlas: `FORCE=1 /usr/local/bin/plot-preview-deploy.sh`.
