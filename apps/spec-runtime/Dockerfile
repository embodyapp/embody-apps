# The spec runtime image: one image for every published Builder app. Build only from the clean
# context made by scripts/prepare-image.mjs (no .env files, databases or build output).
FROM node:24-bookworm-slim AS build
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY framework/ .embody/framework/
COPY repo/ ./
RUN pnpm install --frozen-lockfile --filter @embody-apps/spec-runtime... \
 && pnpm --filter @embody-apps/spec-runtime build

FROM node:24-bookworm-slim
WORKDIR /workspace
COPY --from=build --chown=node:node /workspace /workspace
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
WORKDIR /workspace/apps/spec-runtime
CMD ["node", "dist/src/server.js"]
