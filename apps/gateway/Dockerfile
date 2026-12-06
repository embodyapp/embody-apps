# Build only from the sanitized context created by scripts/prepare-release.mjs.
# One build, four images (one Cloud Run service each), picked with --target:
#   gateway (default)  the workspace gateway, no bundled apps (dist/src/index.js)
#   kanban | crm | admin  one code app's host each (dist/src/app-server.js, EMBODY_APP set here)
FROM node:24-bookworm-slim AS build
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY framework/ .embody/framework/
COPY repo/ ./
RUN pnpm install --frozen-lockfile && pnpm --filter @embody-apps/gateway... build

FROM node:24-bookworm-slim AS runtime
WORKDIR /workspace
COPY --from=build --chown=node:node /workspace /workspace
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
WORKDIR /workspace/apps/gateway

FROM runtime AS kanban
ENV EMBODY_APP=kanban
CMD ["node", "dist/src/app-server.js"]

FROM runtime AS crm
ENV EMBODY_APP=crm
CMD ["node", "dist/src/app-server.js"]

FROM runtime AS admin
ENV EMBODY_APP=admin
CMD ["node", "dist/src/app-server.js"]

FROM runtime AS gateway
CMD ["node", "dist/src/index.js"]
