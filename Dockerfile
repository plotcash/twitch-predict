FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY src ./src
COPY components ./components
COPY lib ./lib
COPY scripts ./scripts
COPY tsconfig.json ./
COPY migrations ./migrations
COPY public ./public
RUN npm run build

# Static site and reverse proxy: docker build --target web
FROM caddy:2.11.9-alpine AS web
ARG RELEASE_SHA=dev
# Production drops every capability, and a binary with file capabilities would not start there.
RUN setcap -r /usr/bin/caddy
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist/web /srv
RUN printf '{"sha":"%s"}\n' "$RELEASE_SHA" > /srv/release.json
USER 1000:1000

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY cloud/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist/cloud ./dist/cloud
COPY --from=build /app/dist/web ./dist/web
COPY migrations ./migrations
COPY scripts/check-plot-idl.mjs ./scripts/check-plot-idl.mjs
COPY programs/plot/idl/plot.json ./programs/plot/idl/plot.json
USER node
# Only the worker is judged (see src/cloud/healthcheck.ts); the API image exits 0. The env gate lets an unhealthy worker stop PID 1 after the start period so the restart policy restarts it.
HEALTHCHECK --interval=15s --timeout=10s --start-period=90s --retries=3 CMD ["sh", "-c", "PLOT_WORKER_STOP_UNHEALTHY=1 exec node dist/cloud/healthcheck.js"]
# exec makes node PID 1, so the SIGTERM the worker health check sends to PID 1 reaches it.
CMD ["sh", "-c", "exec node dist/cloud/${PLOT_PROCESS:-server}.js"]
