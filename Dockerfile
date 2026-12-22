FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# Skip desktop lifecycle scripts; compile only the native module used by the web app.
RUN npm ci --ignore-scripts --replace-registry-host=always --no-audit --no-fund && npm_config_nodedir=/usr/local npm_config_build_from_source=true npm rebuild better-sqlite3
COPY vite.config.js index.html ./
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=8080 ASSETFLOW_WEB_HOST=0.0.0.0 ASSETFLOW_DATA_DIR=/var/lib/assetflow ASSETFLOW_DISABLE_SCHEDULE=1
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY electron ./electron
COPY web ./web
RUN install -d -m 0700 -o node -g node /var/lib/assetflow
USER node:node
RUN test "$(id -u)" != 0 && test -w "$ASSETFLOW_DATA_DIR" && node -e "new (require('better-sqlite3'))(':memory:').close()"
VOLUME ["/var/lib/assetflow"]
EXPOSE 8080
CMD ["node", "web/headless.js"]
