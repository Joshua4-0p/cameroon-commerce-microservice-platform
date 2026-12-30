# E-commerce Monorepo (Cameroon · MoMo/OM via Campay)

Turborepo + pnpm · Next.js 16 · NestJS 12 · gRPC · Prisma 7 on Neon · Redis · RabbitMQ

- Blueprint: [ecommerce-architecture.md](ecommerce-architecture.md)
- Audit (product + architecture): [docs/01-product-and-architecture-audit.md](docs/01-product-and-architecture-audit.md)
- Implementation plan: [docs/02-implementation-plan.md](docs/02-implementation-plan.md)

## Layout

```
apps/
  web-frontend/          Next.js storefront + /admin            :3000
  api-gateway/           REST + WebSocket BFF (only public API)  :8080
  auth-service/          gRPC                                    :5001
  product-service/       gRPC                                    :5002
  order-service/         gRPC                                    :5003
  payment-service/       gRPC                                    :5004
  messaging-service/     gRPC (chat bidi stream)                 :5005
  notification-service/  gRPC                                    :5006
packages/
  proto/        .proto contracts + generated TS (ts-proto)
  database/     Prisma schema (one Postgres schema per service) + client
  service-kit/  shared by the 6 services: startGrpcService() (+ gRPC health check), PrismaService
  contracts/    zod schemas for REST payloads, shared by web-frontend and api-gateway
  storage/      S3 uploads/downloads
  tsconfig/     shared TS presets
  eslint-config/
Dockerfile      one image recipe for every Nest app (ARG APP)
```

## Getting started

Requires Node 24, pnpm 10, Docker.

```bash
pnpm install
cp .env.example .env        # then add Campay sandbox keys; DATABASE_URL already points at the local Postgres
pnpm infra:up               # Postgres + Redis + RabbitMQ in Docker
pnpm --filter @repo/database exec prisma migrate deploy   # create the tables: applies the committed migrations
pnpm build                  # the seeds import the built workspace packages and the generated Prisma client
pnpm --filter auth-service seed:admin          # first ADMIN (SEED_ADMIN_* in .env)
pnpm --filter order-service seed:locations     # Cameroon places + delivery rates
pnpm --filter product-service seed:categories  # category tree
pnpm --filter product-service seed:demo        # optional: ~300 demo books (dev only)
pnpm dev                    # every app in watch mode
```

Gateway liveness: http://localhost:8080/api/health · readiness (503 unless every service is up with its database and broker reachable): http://localhost:8080/api/health/ready · RabbitMQ UI: http://localhost:15672 (guest/guest)

The local database lives in the Docker volume `postgres-data`: `pnpm infra:down` keeps it, `docker compose down -v` deletes it (with Redis' and RabbitMQ's data). To work against Neon instead, put its URLs in `.env` (`neon env pull`).

## Everyday commands

| Command                             | Does                                                              |
| ----------------------------------- | ----------------------------------------------------------------- |
| `pnpm proto:gen`                    | Regenerate TS types after editing `packages/proto/protos/*.proto` |
| `pnpm db:migrate`                   | `prisma migrate dev`: create a new migration from `schema.prisma` (`DATABASE_URL_UNPOOLED`); apply committed ones with `migrate deploy` |
| `pnpm db:studio`                    | Browse the database                                               |
| `pnpm build` / `lint` / `typecheck` / `test` | Across the monorepo, Turbo-cached (tests: Vitest) |
| `pnpm --filter product-service dev` | Run one app                                                       |
| `docker compose up --build`         | Full stack in containers (needs `S3_PUBLIC_BASE_URL` in `.env`)   |

## Campay webhooks in local development

Campay reports a payment's result by calling a **public HTTPS URL** once (a GET, never retried). Locally, expose the gateway through a tunnel:

```bash
pnpm dev                                          # gateway on :8080 (plus every service)
cloudflared tunnel --url http://localhost:8080     # prints https://<random>.trycloudflare.com
# or: ngrok http 8080                              # prints https://<random>.ngrok-free.app
```

In the Campay dashboard (demo app > settings) set the webhook URL to `https://<tunnel host>/api/webhooks/campay`, method **GET**, and copy the app's webhook key into `CAMPAY_WEBHOOK_KEY`. The quick-tunnel host changes on every start, so update the dashboard each time (or use a named tunnel).

Without a tunnel, payments still complete: payment-service polls Campay for every pending payment (5 s, 10 s, 20 s, then every 30 s, up to the 5-minute wait). The webhook only makes it faster. Never trust a webhook's own fields: the service checks the JWT signature, then re-queries Campay for the status.

Demo mode: with `CAMPAY_TEST_AMOUNT_XAF=25`, every payment collects 25 XAF whatever the order total (the demo account accepts only 10–25 XAF). The service refuses to start if that variable is set while `CAMPAY_BASE_URL` is the live API.

## CI

`.github/workflows/ci.yml` runs on pushes to `main` / `release-*` and on pull requests, in three jobs:

- **checks** (always, forks too, no secrets): `pnpm audit --audit-level high`, then `turbo run build lint typecheck` and
  the unit tests (no database), with Redis and RabbitMQ as job services.
- **integration** (when `NEON_PROJECT_ID` is set): a throwaway Neon branch per run (expires after a day), `prisma
  migrate deploy` + `migrate status` + a drift check (`migrate diff` against `schema.prisma`), every test including the
  `*.integration.test.ts` ones, then the branch is deleted.
- **e2e** (when `E2E_ENABLED` is `"true"` too): the whole stack on the runner against a branch copy of the dev data, and
  Playwright (`apps/web-frontend/e2e`) against the fake Campay; then the E2E cleanup on that branch.

Configure in GitHub (Settings > Secrets and variables > Actions):

| Name                  | Kind     | Value                                                     |
| --------------------- | -------- | --------------------------------------------------------- |
| `NEON_API_KEY`        | secret   | Neon API key **scoped to this project only** (project settings > API keys), not a personal or org-wide key |
| `SEED_ADMIN_PHONE`    | secret   | the parent branch's seeded admin (e2e; the job fails without it) |
| `SEED_ADMIN_PASSWORD` | secret   | its password (e2e)                                         |
| `NEON_PROJECT_ID`     | variable | Neon project ID (the `projectId` in `.neon`); enables integration |
| `NEON_PARENT_BRANCH`  | variable | optional: branch to copy (default: the project's default branch) |
| `NEON_DATABASE` / `NEON_ROLE` | variables | optional: the app's database and its owner role (default `neondb` / `neondb_owner`) |
| `E2E_ENABLED`         | variable | `"true"` to run e2e                                        |
| `S3_PUBLIC_BASE_URL`  | variable | public media base URL of the parent data (book images)     |
| `AWS_REGION`, `S3_BUCKET` | variables | optional: only for paths that sign S3 URLs           |

## Rules

- A service only touches its own Postgres schema. Other services' data comes via gRPC or events.
- Money is integer XAF.
- Only `api-gateway` (and `web-frontend`) are exposed publicly.
