# syntax=docker/dockerfile:1
# Shared image recipe for every NestJS app. Usage:
#   docker build --build-arg APP=product-service --build-arg PORT=5002 -t product-service .
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS base
RUN npm i -g pnpm@10.12.4 turbo@2
WORKDIR /app

# 1. Prune the monorepo down to APP and its workspace deps.
FROM base AS pruner
ARG APP
COPY . .
RUN turbo prune ${APP} --docker

# 2. Install (cached on lockfile), build, then copy a prod-only, self-contained bundle.
FROM base AS builder
ARG APP
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
RUN turbo run build --filter=${APP}
RUN pnpm --filter=${APP} deploy --prod --legacy /out

# 3. Runtime.
FROM ${NODE_IMAGE} AS runner
ARG PORT=5000
ENV NODE_ENV=production PORT=${PORT}
WORKDIR /app
COPY --from=builder --chown=node:node /out .
USER node
EXPOSE ${PORT}
CMD ["node", "dist/main.js"]
