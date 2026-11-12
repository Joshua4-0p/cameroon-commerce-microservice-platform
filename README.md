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

Gateway health: http://localhost:8080/api/health · RabbitMQ UI: http://localhost:15672 (guest/guest)

## Everyday commands

| Command                             | Does                                                              |
| ----------------------------------- | ----------------------------------------------------------------- |
| `pnpm proto:gen`                    | Regenerate TS types after editing `packages/proto/protos/*.proto` |
| `pnpm db:migrate`                   | Create/apply a Prisma migration (uses the direct Neon URL)        |
| `pnpm db:studio`                    | Browse the database                                               |
| `pnpm build` / `lint` / `typecheck` | Across the monorepo, Turbo-cached                                 |
| `pnpm --filter product-service dev` | Run one app                                                       |
| `docker compose up --build`         | Full stack in containers                                          |

## Rules

- A service only touches its own Postgres schema. Other services' data comes via gRPC or events.
- Money is integer XAF.
- Only `api-gateway` (and `web-frontend`) are exposed publicly.
