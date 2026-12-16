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
cp .env.example .env        # then add Campay sandbox keys
neon env pull               # writes DATABASE_URL (pooled) + DATABASE_URL_UNPOOLED into .env
pnpm db:migrate             # apply migrations on Neon (uses the unpooled URL)
pnpm infra:up               # Redis + RabbitMQ
pnpm dev                    # every app in watch mode
```

Gateway liveness: http://localhost:8080/api/health · readiness (every service, 503 if one is down): http://localhost:8080/api/health/ready · RabbitMQ UI: http://localhost:15672 (guest/guest)

## Everyday commands

| Command                             | Does                                                              |
| ----------------------------------- | ----------------------------------------------------------------- |
| `pnpm proto:gen`                    | Regenerate TS types after editing `packages/proto/protos/*.proto` |
| `pnpm db:migrate`                   | Create/apply a Prisma migration (uses the direct Neon URL)        |
| `pnpm db:studio`                    | Browse the database                                               |
| `pnpm build` / `lint` / `typecheck` / `test` | Across the monorepo, Turbo-cached (tests: Vitest) |
| `pnpm --filter product-service dev` | Run one app                                                       |
| `docker compose up --build`         | Full stack in containers                                          |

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

`.github/workflows/ci.yml` runs on pushes to `main` / `release-*` and on pull requests: install, restore the Turbo cache, create a Neon branch for the run (expires after 1 day), `prisma migrate deploy` + `prisma migrate status` on it, `turbo run build lint typecheck test`, then delete the branch.

Configure in GitHub (Settings > Secrets and variables > Actions):

| Name              | Kind     | Value                                                     |
| ----------------- | -------- | --------------------------------------------------------- |
| `NEON_API_KEY`    | secret   | Neon API key **scoped to this project only** (project settings > API keys), not a personal or org-wide key |
| `NEON_PROJECT_ID` | variable | Neon project ID (the `projectId` in `.neon`)              |

## Rules

- A service only touches its own Postgres schema. Other services' data comes via gRPC or events.
- Money is integer XAF.
- Only `api-gateway` (and `web-frontend`) are exposed publicly.
