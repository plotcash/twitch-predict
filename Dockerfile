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
CMD ["sh", "-c", "node dist/cloud/${PLOT_PROCESS:-server}.js"]
