# Build only from the sanitized context created by scripts/prepare-release.mjs.
FROM node:24-bookworm-slim AS build
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY framework/ .embody/framework/
COPY repo/ ./
RUN pnpm install --frozen-lockfile && pnpm --filter @embody-apps/gateway... build

FROM node:24-bookworm-slim
WORKDIR /workspace
COPY --from=build --chown=node:node /workspace /workspace
USER node
ENV NODE_ENV=production
EXPOSE 8080
WORKDIR /workspace/apps/gateway
CMD ["node", "dist/src/index.js"]
