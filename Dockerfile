# syntax=docker/dockerfile:1
# Shared image recipe for every NestJS app. Usage:
#   docker build --build-arg APP=product-service --build-arg PORT=5002 -t product-service .
# Migrations are NOT run from these images (no Prisma CLI inside, X3): use the `migrator` target or CI, see
# docs/04-production-runbook.md:  docker build --target migrator --build-arg APP=auth-service -t ecommerce-migrator .
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS base
RUN npm i -g pnpm@10.12.4 turbo@2.11.10 # turbo as in pnpm-lock.yaml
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
# X3: what only build and migration tools need. The Prisma CLI, Studio and engines come in as @prisma/client's optional
# peer (resolved in the workspace); TypeScript is the other optional peer. The runtime uses only @prisma/client's
# PostgreSQL query compiler. Source maps and type declarations are never loaded. A missing module would fail the boot
# check below, not the running service.
RUN cd /out/node_modules/.pnpm \
 && rm -rf prisma@* @prisma+studio-core@* @prisma+engines@* @prisma+engines-version@* @prisma+fetch-engine@* @prisma+get-platform@* \
      @prisma+dev@* @prisma+config@* @prisma+query-plan-executor@* @prisma+streams-local@* @electric-sql+* \
      typescript@* effect@* react@* react-dom@* @visx+* elkjs@* mysql2@* valibot@* remeda@* jiti@* fast-check@* @types+* \
 && find /out/node_modules -path '*/@prisma/client/runtime/*' \( -name '*cockroachdb*' -o -name '*mysql*' -o -name '*sqlite*' -o -name '*sqlserver*' -o -name '*.mjs' \) -delete \
 && find /out/node_modules \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' -o -name '*.md' -o -name '*.markdown' \) -type f -delete \
 && find /out/node_modules -type l ! -exec test -e {} \; -delete
# Boot check: every module the app loads resolves (DI and env are not needed to load them).
RUN cd /out && node -e "require('./dist/app.module.js'); process.exit(0)"

# Migrations (the Prisma CLI lives here only; this stage sits before the runtime so a plain build gives the runtime). Run once per release before the services, with
# DATABASE_URL_UNPOOLED pointing at production:  docker run --rm -e DATABASE_URL_UNPOOLED ecommerce-migrator
FROM base AS migrator
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --filter @repo/database...
COPY --from=pruner /app/out/full/ .
WORKDIR /app/packages/database
CMD ["sh", "-c", "pnpm exec prisma migrate deploy && pnpm exec prisma migrate status"]

# 3. Runtime: node + the app, no npm/corepack/yarn (not needed to run, and fewer CVEs to patch).
FROM ${NODE_IMAGE} AS runner
ARG APP
ARG PORT=5000
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production PORT=${PORT} SERVICE_NAME=${APP}
WORKDIR /app
COPY --from=builder --chown=node:node /out .
USER node
EXPOSE ${PORT}
CMD ["node", "dist/main.js"]
