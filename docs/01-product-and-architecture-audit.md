# Product & Architecture Audit

**Scope:** review of `ecommerce-architecture.md` plus the additional requirements (WebSocket ↔ gRPC chat, admin panel, Campay MoMo/OM, tiered shipping).
**Market:** Cameroon (XAF, bilingual FR/EN, mobile-money-first, mobile-data-first).

| Revision | Date       | Change                                                                                                                                                                                                                                                                               |
| -------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1        | 2026-11-11 | First audit                                                                                                                                                                                                                                                                          |
| 2        | 2026-11-12 | **Every proposed feature (Must, Should, Could) is now in scope** and mapped to a phase. Stable IDs added for traceability. Findings from the scaffold and Neon setup added (B.4). Unsupported claims removed. Decisions updated (variants, Neon region).                             |
| 3        | 2026-11-12 | **Storage decided: your AWS S3 bucket** (R7). **Campay demo limits** recorded: 10–25 XAF per deposit, withdrawal and payout (R5). **Customer notifications go by email first (EmailJS)**; SMS/WhatsApp follows once a provider is chosen (F17, F21, F22, F32). Findings X6–X8 added. |

**How to read this document.** Every item has an ID (`S`, `G`, `F`, `U`, `D`, `R`, `X`). `docs/02-implementation-plan.md` §7 maps **every ID to the phase that delivers it**. If an ID is missing from that table, the plan is incomplete.

MoSCoW labels no longer decide _whether_ a feature is built. They decide _when_:

| Priority    | Release                                    | Phases                                                                                            |
| ----------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Must have   | **Release 1 — MVP launch**                 | 0–10                                                                                              |
| Should have | **Release 2** (about a month after launch) | 11–13. Four Should-haves are pulled into Release 1 because adding them later costs more (see A.3) |
| Could have  | **Release 3 — growth**                     | 14–17                                                                                             |
| Won't have  | Not planned                                | —                                                                                                 |

---

## Part A — Product audit (Product Manager view)

### A.0 Original blueprint scope (kept in full)

| ID  | User stories from `ecommerce-architecture.md` + your additions                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Sign up and log in securely; services validate identity for the gateway                                                                                                                            |
| S2  | Admin creates categories and products (price, attributes, images, quantity); bulk upload of many products under one category; customers browse, filter by category and see stock                   |
| S3  | Five-tier delivery address at checkout; admin sets shipping fees per location; fee added to the bill before payment                                                                                |
| S4  | Pay with MTN Mobile Money or Orange Money through Campay (sandbox first)                                                                                                                           |
| S5  | Customer starts a live chat about a product; admin workspace to review, assign and answer conversations. Browser ↔ gateway over WebSocket, gateway ↔ chat service over a gRPC bidirectional stream |
| S6  | Admin alerts for every new order, every confirmed payment, and products running low against their threshold                                                                                        |

### A.1 What the blueprint gets right

| Strength                                                                       | Why it matters                                                                                                         |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Mobile money only (MTN MoMo + Orange Money) via Campay                         | Mobile money is the dominant way people pay online in Cameroon; card-only checkout would exclude most customers.       |
| Five-tier delivery address (Region → Division → Sub-division → City → Quarter) | Many streets have no names; riders navigate by quarter and landmark.                                                   |
| Admin-configurable shipping per location                                       | An unexpected delivery fee at the end of checkout is a common reason to abandon a cart. Showing it early builds trust. |
| Live chat tied to a product                                                    | Customers often want to ask a person before paying. Chat is a sales tool, not only support.                            |
| Low-stock alerts and bulk upload                                               | Small teams run these stores; both save hours every week.                                                              |

### A.2 Gaps in the blueprint (required to complete the user stories)

| ID  | Gap                                                                  | Impact if missing                                                               | Resolution                                                                                                           |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| G1  | **No cart** in any service                                           | Checkout cannot exist                                                           | Cart (guest + logged-in, merged on login) owned by `order-service`                                                   |
| G2  | **No order lifecycle** (statuses, history, who changed what)         | Admin cannot fulfil; customer cannot track                                      | `PENDING_PAYMENT → PAID → PROCESSING → SHIPPED → DELIVERED` (+ `CANCELLED / EXPIRED / REFUNDED`) with status history |
| G3  | **Stock "absolute holds" have no expiry**                            | A customer who ignores the MoMo prompt locks stock forever                      | Reservations with a 15-minute TTL, released automatically by a sweeper                                               |
| G4  | **Payment is asynchronous, but the blueprint treats it as one call** | Campay sends a prompt to the phone; the result arrives seconds to minutes later | Payment state machine + webhook + polling fallback + a "confirm on your phone" waiting screen                        |
| G5  | **Late payments** (paid after the reservation expired)               | Money taken, no stock, angry customer                                           | Re-reserve if available, otherwise flag for refund and alert the admin                                               |
| G6  | **No roles beyond "admin"**                                          | The support agent sees revenue; the stock clerk can change prices               | RBAC: `ADMIN`, `INVENTORY_MANAGER`, `SUPPORT_AGENT`, `CUSTOMER` (+ `RIDER` in Phase 17)                              |
| G7  | **No media storage**                                                 | Product images cannot be uploaded (and must never pass through gRPC)            | Direct-to-storage signed uploads (R7)                                                                                |
| G8  | **Bulk upload has no validation or feedback**                        | One bad row in 5,000 leads to a silent partial import                           | Template download → dry-run preview → import → per-row error report                                                  |
| G9  | **No inventory audit trail**                                         | "Where did 12 units go?" cannot be answered                                     | Append-only `StockMovement` ledger (initial, restock, sale, correction, damage, return)                              |
| G10 | **Address is free text only**                                        | Riders cannot find customers                                                    | Mandatory **landmark** field + recipient phone, separate from the payer phone                                        |
| G11 | **Shipping fallback undefined**                                      | A location without a configured rate breaks checkout                            | "Most specific tier wins", plus a national default rate                                                              |
| G12 | **No language strategy**                                             | Cameroon is officially bilingual; one language shuts out part of the market     | French + English from day one (UI and notifications)                                                                 |

### A.3 Features (all in scope, ordered by release)

#### Must have — Release 1 (MVP)

| ID  | Feature                                                                   | Notes                                                                                                                                   |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| F01 | Bilingual FR/EN storefront, admin and notifications                       | `next-intl`; locale stored on the user; FR default. Resolves G12                                                                        |
| F02 | Phone-number-first sign-up/login                                          | Phone is the identity everyone has; email optional                                                                                      |
| F03 | Persistent cart (guest → user merge)                                      | Resolves G1                                                                                                                             |
| F04 | Order tracking page with status timeline                                  | Resolves G2 for customers; fewer "where is my order?" chats                                                                             |
| F05 | Automatic MoMo vs OM detection from the phone prefix                      | The operator is pre-selected; the customer can change it. Prefix table kept in config                                                   |
| F06 | Payment waiting screen                                                    | Shows the USSD code returned by Campay (for when the prompt doesn't appear) and a live status, with retry or switch-operator on failure |
| F07 | Saved delivery addresses (address book)                                   | Repeat customers skip five dropdowns                                                                                                    |
| F08 | Shipping rates with national default + delivery ETA                       | Resolves G11. "Delivery to Bonamoussadi: 1 000 FCFA, 1–2 days"                                                                          |
| F09 | Admin order management                                                    | List, filter, change status, printable packing slip                                                                                     |
| F10 | Inventory ledger + per-product (per-variant) low-stock threshold          | Resolves G9                                                                                                                             |
| F11 | Bulk import with template, dry-run and error report                       | Resolves G8. **Upsert by SKU**, so re-uploading a sheet restocks instead of duplicating                                                 |
| F12 | Role-based access (RBAC)                                                  | Resolves G6                                                                                                                             |
| F13 | Admin real-time notification centre                                       | New order, payment success/failure, low/out of stock, import finished                                                                   |
| F14 | Chat linked to a product **or an order**, agent assignment, unread counts | Makes S5 operational                                                                                                                    |

#### Should have — Release 2

Four of these are **pulled into Release 1**, because building them later would mean reworking data or screens already built.

| ID  | Feature                                                                                                       | Release / phase                                                                                                                   | Notes                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F15 | **Product variants** (size/colour, each with its own SKU, stock and optional price)                           | **R1 — Phase 2**                                                                                                                  | Adding variants later means migrating stock, reservations, cart and order data. A simple product is a product with one default variant                                                                                         |
| F16 | Search with typo tolerance                                                                                    | Basic search R1 (Phase 2), typo tolerance R2 (Phase 13)                                                                           | Postgres full-text + `pg_trgm`; no new infrastructure                                                                                                                                                                          |
| F17 | Customer order and payment notifications: **email first (EmailJS)**, SMS / WhatsApp once a provider is chosen | Admin email R1 — Phase 7; customer email R2 — Phase 11; SMS/WhatsApp added to the same channel layer when the provider is decided | "Your order CMD-00123 has shipped". Email is optional at sign-up (F02), so checkout asks for an email address (optional, pre-filled) "to receive order updates"; customers without one still see every status in their account |
| F18 | Promo codes (fixed amount / % / free shipping)                                                                | R2 — Phase 12                                                                                                                     | Usage limits, expiry, minimum order                                                                                                                                                                                            |
| F19 | Free-shipping threshold per zone                                                                              | R2 — Phase 12                                                                                                                     | "Free delivery in Douala over 25 000 FCFA"                                                                                                                                                                                     |
| F20 | Admin dashboard KPIs                                                                                          | **R1 — Phase 9**                                                                                                                  | Revenue, orders, top products, sales by region, payment success rate. The dashboard is the admin home page, so it is built with the admin                                                                                      |
| F21 | Chat productivity: typing indicator, canned replies, offline → email (SMS later)                              | Typing **R1 — Phase 8**; canned replies R2 — Phase 13; offline fallback R2 — Phase 11                                             | The typing indicator belongs to the chat protocol built in Phase 8                                                                                                                                                             |
| F22 | Back-in-stock alerts for customers                                                                            | R2 — Phase 11                                                                                                                     | Subscribe on an out-of-stock variant; notified by email (SMS later) on restock                                                                                                                                                 |
| F23 | Receipt / invoice (printable and downloadable as PDF)                                                         | R2 — Phase 13                                                                                                                     | Proof of purchase                                                                                                                                                                                                              |
| F24 | Admin audit log                                                                                               | **R1 — written from Phase 1, viewer in Phase 9**                                                                                  | Entries must be written when each change happens; they cannot be reconstructed later                                                                                                                                           |

#### Could have — Release 3

| ID  | Feature                                                 | Phase | Notes                                                                                                                                                                                                        |
| --- | ------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F25 | Cash on delivery / pay on pickup                        | 16    | **Off by default.** You said MoMo and OM only for now; it ships behind a setting you enable per zone when you decide to                                                                                      |
| F26 | Pickup points (relay points)                            | 16    | Cheaper than door delivery in dense quarters                                                                                                                                                                 |
| F27 | Reviews and ratings (verified purchase only, moderated) | 14    | Social proof                                                                                                                                                                                                 |
| F28 | Wishlist                                                | 14    |                                                                                                                                                                                                              |
| F29 | Refunds via Campay disbursement                         | 16    | Until then, refunds are done manually and recorded in the admin. Demo payouts are capped at 10–25 XAF (R5)                                                                                                   |
| F30 | Flash sales / scheduled prices                          | 15    | Start/end times, strikethrough price                                                                                                                                                                         |
| F31 | PWA (installable, offline catalogue cache)              | 15    | An installable app without the Play Store; saves data on repeat visits                                                                                                                                       |
| F32 | Delivery rider workflow                                 | 17    | `RIDER` role, assigned deliveries on a mobile web view, pick-up/delivered updates with proof of delivery (the customer's one-time code is shown on their order page and emailed), customer sees rider status |

#### Won't have (not planned)

Card payments, multi-vendor marketplace, multi-currency, loyalty points. Each is a product of its own and would need a separate audit.

### A.4 Market-specific UX rules (apply to every screen, every phase)

| ID  | Rule                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| U1  | **Low bandwidth first:** images served as AVIF/WebP at the right size, a JS budget per route (target under ~200 KB), nothing that needs 4G |
| U2  | **Prices:** `12 500 FCFA`, no decimals, space as thousands separator. Integers end to end                                                  |
| U3  | **Phone input:** fixed `+237` prefix, 9-digit validation                                                                                   |
| U4  | **Trust signals:** delivery fee and total visible _before_ login; WhatsApp/phone contact visible; order number on every message            |
| U5  | **Every payment state is a screen:** pending, success, failed, expired. Never a spinner with no way out                                    |

---

## Part B — Architecture audit (Senior Engineer view)

### B.1 Defects in the blueprint (fixed in the scaffold)

| ID  | Issue in `ecommerce-architecture.md`                                      | Fix applied                                                                                                                     | Status                                |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| D1  | `turbo.json` uses `"pipeline"`, which **Turborepo 2 rejects**             | Uses `"tasks"`; root `package.json` sets `packageManager` (required by Turbo 2)                                                 | ✅ Done                               |
| D2  | `node:20-alpine` / `node >=20`; Node 20 reached end-of-life in April 2026 | Node 24 LTS images; engines `>=22.12`                                                                                           | ✅ Done                               |
| D3  | Dockerfile copies the **whole monorepo `node_modules`** into each image   | `turbo prune --docker` + `pnpm deploy --prod`, cache-mounted store, non-root user                                               | ✅ Done; image still ~760 MB (see X3) |
| D4  | Six near-identical Dockerfiles                                            | One parameterised Dockerfile for all Nest apps + one for Next.js (standalone output)                                            | ✅ Done                               |
| D5  | `docker-compose` `version:` key (obsolete) and **secrets written inline** | Removed; secrets via `env_file: .env` (gitignored); `.env.example` committed                                                    | ✅ Done                               |
| D6  | Gateway only knows 3 of 6 services                                        | All 6 gRPC clients registered                                                                                                   | ✅ Done                               |
| D7  | No Redis or message broker                                                | Redis (chat fan-out, presence, rate limiting) + RabbitMQ (durable events) in compose                                            | ✅ Done                               |
| D8  | One database URL everywhere                                               | Neon **pooled** `DATABASE_URL` at runtime, **direct** `DATABASE_URL_UNPOOLED` for migrations (the names `neon env pull` writes) | ✅ Done                               |
| D9  | "gRPC-Web" from the browser                                               | Dropped. Browser ↔ gateway is REST + WebSocket; gRPC-Web would need an Envoy proxy and adds nothing here                        | ✅ Done                               |
| D10 | pnpm 10 silently skips install scripts (Prisma, argon2, protobufjs…)      | Allow-list in `pnpm-workspace.yaml`                                                                                             | ✅ Done                               |

### B.2 Structural risks and the decisions taken

**R1. Shared database package = distributed monolith risk.**
One Prisma schema imported by every service invites `order-service` to query `catalog` tables directly. That couples deploys and schemas, so you pay the cost of microservices without the benefit.
**Decision:** one Neon database, **one Postgres schema per service** (`auth`, `catalog`, `orders`, `payments`, `messaging`, `notifications`), **no cross-schema relations** (ID columns only). A service touches only its own schema; everything else goes through gRPC or events. Splitting into separate databases later is a configuration change. _(Applied: initial migration on Neon.)_

**R2. "Internal loops" for events are unspecified, and payment events must never be lost.**
**Decision:** RabbitMQ topic exchange `ecommerce.events`, using NestJS's built-in RMQ transport. Producers use a **transactional outbox**: the event row is written in the same DB transaction as the state change, then relayed. Consumers are idempotent (`dedupeKey`). gRPC carries queries and commands; RabbitMQ carries facts that already happened.

| Event                                        | Producer | Consumers                         | Phase            |
| -------------------------------------------- | -------- | --------------------------------- | ---------------- |
| `order.created`, `order.status_changed`      | order    | notification                      | 7                |
| `payment.succeeded`, `payment.failed`        | payment  | order, notification               | 7                |
| `stock.low`, `stock.out`                     | product  | notification                      | 7                |
| `import.completed`                           | product  | notification                      | 7                |
| `catalog.bulk_import.requested` (work queue) | product  | product (worker)                  | 3 (queue from 7) |
| `stock.restocked`                            | product  | notification (back-in-stock, F22) | 11               |
| `payment.refunded`                           | payment  | order, notification               | 16               |
| `delivery.status_changed`                    | order    | notification                      | 17               |

**R3. Auth round-trip on every request.**
The blueprint calls `auth-service` over gRPC to validate every bearer token. That adds a network hop to every request and makes `auth-service` a single point of failure.
**Decision:** the gateway **verifies JWTs locally** (signature + expiry). `auth-service` is called only for login, register, refresh, logout and user lookup. Access token: 15 min. Refresh token: 30 days, **rotated**; reuse of a revoked token revokes the whole token family. Tokens live in **httpOnly, Secure, SameSite=Lax cookies**, never in `localStorage`.

**R4. Stock oversell under concurrency.**
**Decision:** reservations use one conditional update per line, all inside a single transaction:
`UPDATE variants SET stock_reserved = stock_reserved + :q WHERE id = :id AND stock_on_hand - stock_reserved >= :q`.
Zero rows updated means insufficient stock, and the whole transaction rolls back. Expiry sweepers use `FOR UPDATE SKIP LOCKED`, so several replicas can run them safely. (Stock lives on the variant, F15.)

**R5. Campay specifics.**

- The flow is `POST /collect/` → the customer approves a USSD prompt on the phone → Campay calls the **webhook** (a GET with query params and a JWT `signature` signed with the webhook key) → we verify the signature, **then re-query the transaction status** before trusting it.
- **Polling fallback** (`GET /transaction/{reference}/`) with backoff, because webhooks can be lost.
- Integer amounts only. `external_reference` = our payment id, which gives idempotency.
- The webhook needs a **public HTTPS URL**. It enters through the gateway (the only public backend port) at `/api/webhooks/campay` and is forwarded over gRPC. Local development needs a tunnel (cloudflared/ngrok).
- **Demo account limits: minimum 10 XAF, maximum 25 XAF** for deposits (collect), withdrawals and payouts. Real order totals are thousands of francs, so in demo mode the payment service charges `CAMPAY_TEST_AMOUNT_XAF` (25) instead of the order total and records both amounts. Verification compares Campay's amount with the amount actually charged. The service refuses to start if a test amount is set while `CAMPAY_BASE_URL` points at the live API.
- Credentials (demo) are configured and verified: token endpoint and balance read both succeed with the username/password and with the permanent token. Live credentials replace them in Phase 10.
- Refunds (F29) use Campay's disbursement (withdraw) API; demo payouts follow the same 10–25 XAF limits.

**R6. Chat over WebSocket ↔ gRPC bidirectional stream (your design, validated).**
Your reasoning is correct: polling is wasteful, browsers support WebSockets natively, and the gateway translates between the two protocols.

- Gateway: Socket.IO namespace `/chat`, authenticated **at handshake** from the auth cookie. The gateway stamps `user_id`/`role` from the verified token onto every event, so a client can never claim to be someone else.
- **One bidi stream per connected socket.** The stream lives exactly as long as the socket, which keeps it simple to reason about.
  _Ceiling:_ fine into the thousands of concurrent users (HTTP/2 multiplexes the streams over one connection). Beyond that, switch to one multiplexed stream per gateway instance.
- `messaging-service` replicas fan out through **Redis pub/sub**, so a customer on replica A reaches an agent on replica B. Gateway replicas use the Socket.IO Redis adapter.
- Typing and presence live only in Redis, never in Postgres.
- `client_message_id` makes resends after a reconnect idempotent.

**R7. Media through gRPC.**
gRPC's default message cap is 4 MB, and images do not belong in service-to-service traffic anyway.
**Decision:** every file lives in **one AWS S3 bucket**: `e-commerce-microservice-application-646217539697-us-east-1-an` (us-east-1, SSE-S3 encryption, ACLs disabled). The browser uploads **directly to S3** with a **presigned POST** issued by the gateway; S3 itself enforces the allowed content type and the maximum size. Services store only object keys/URLs. Shared code: `packages/storage` (`@repo/storage`).

| Prefix                     | Contents                             | Allowed types / max size     | Access                |
| -------------------------- | ------------------------------------ | ---------------------------- | --------------------- |
| `public/products/`         | Product and variant images           | JPEG, PNG, WebP, AVIF · 5 MB | Public read           |
| `public/categories/`       | Category images                      | JPEG, PNG, WebP, AVIF · 2 MB | Public read           |
| `private/imports/`         | Bulk-import source files             | CSV, JSON · 20 MB            | Server only           |
| `private/import-reports/`  | Bulk-import error reports            | CSV · 20 MB                  | Presigned GET (5 min) |
| `private/delivery-proofs/` | Rider proof-of-delivery photos (F32) | JPEG, PNG, WebP, AVIF · 5 MB | Presigned GET (5 min) |

- **Image delivery:** Next/Image resizes and converts to AVIF/WebP (U1); `next.config.ts` allows the bucket's `public/` path.
- **Public read** of `public/*` needs a bucket policy (pending, X8). In Phase 10, **CloudFront with Origin Access Control** goes in front of the bucket (caching, HTTPS on your domain, no public bucket), and `S3_PUBLIC_BASE_URL` switches to the CloudFront domain without code changes.
- **Credentials:** locally the AWS SDK uses your AWS CLI `default` profile. Production uses a dedicated least-privilege IAM role or user limited to `s3:PutObject`, `s3:GetObject` and `s3:DeleteObject` on this bucket (Phase 10), never the admin user.
- **CORS:** applied for `http://localhost:3000` (GET, HEAD, POST); the production domain is added in Phase 10.

**R8. Observability is absent.**
**Decision:** structured JSON logs (pino) with a correlation id carried from the gateway into gRPC metadata and events; a gRPC health-check service on each microservice (Phase 0); OpenTelemetry traces and alerting (Phase 10).

**R9. Neon placement.**
The project created during setup (`muddy-hall-20232832`) is in **AWS us-east-1**. Neon projects cannot change region.
**Decision:** keep us-east-1 for development. Before launch (Phase 10), create the production project in **AWS eu-central-1 (Frankfurt)**, the Neon region closest to Central Africa, and host the services in the same region. Use **Neon branches** for preview and CI databases throughout.

### B.3 Versions pinned by the scaffold

| Tool       | Version                                                       | Note                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js    | 24 LTS                                                        |                                                                                                                                                                                           |
| pnpm       | 10.12.4                                                       |                                                                                                                                                                                           |
| Turborepo  | 2.11                                                          |                                                                                                                                                                                           |
| TypeScript | 6.0                                                           | TS 7 (native compiler) is not yet supported by typescript-eslint or the Nest CLI build; upgrade once both support it                                                                      |
| NestJS     | 12.4                                                          |                                                                                                                                                                                           |
| Next.js    | 16.4 (React 19.3, Tailwind 4)                                 | Cache Components enabled by the template                                                                                                                                                  |
| Prisma     | 7.10.1 + `@prisma/adapter-pg` (node-postgres)                 | Prisma 7 requires a driver adapter. `latest` resolved to an 8.0 **release candidate**, so the version is pinned exactly. node-postgres matches the Neon guidance for long-running servers |
| gRPC       | `@grpc/grpc-js` 1.14, types generated by `ts-proto` via `buf` |                                                                                                                                                                                           |

### B.4 Findings from the scaffold and Neon setup

| ID  | Finding                                                                                                                                        | Rule / action                                                                                                                                                                                                                                                                                                               | Where in the plan                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| X1  | ts-proto's class-level `@<Service>ControllerMethods()` decorator crashes when a controller implements only some RPCs                           | Use per-method `@GrpcMethod(SERVICE_NAME)` while a service is partially implemented                                                                                                                                                                                                                                         | Cross-cutting conventions        |
| X2  | The first Prisma migration lost its connection mid-way and left a **partly applied** schema, then a stale session held Prisma's migration lock | Check `migrate status` after every migration in CI; if a migration fails half-way on a branch, reset the branch instead of patching it. The stale session ended on its own                                                                                                                                                  | Phase 0 (CI), Phase 10 (runbook) |
| X3  | The service image is ~760 MB because `@prisma/client`'s optional peer pulls the `prisma` CLI (+ Studio, TypeScript) into the production bundle | Prune it in the runner stage; target under 250 MB per service                                                                                                                                                                                                                                                               | Phase 10                         |
| X4  | `pg` warns that `sslmode=require` is treated as `verify-full`                                                                                  | Harmless today (connections are fully verified). Set `sslmode=verify-full` explicitly when the next `pg` major lands                                                                                                                                                                                                        | Phase 10                         |
| X5  | `neon init` writes MCP configuration into other AI tools' global settings                                                                      | Nothing to do in the repo; be aware when re-running it                                                                                                                                                                                                                                                                      | —                                |
| X6  | EmailJS rejects server-side calls ("API access from non-browser environments is currently disabled"). The service ID and public key are valid  | Enable non-browser access in EmailJS → Account → Security, then add the **private key** and a **template ID** to `.env`. Server-side sending keeps keys off the browser and lets backend events trigger emails. One generic template (`to_email`, `subject`, HTML body) serves every message; the app renders FR/EN content | Phase 0 (remaining), Phase 7     |
| X7  | Locally, S3 access uses the AWS CLI `default` profile, a sign-in session that expires (other profiles on this machine already have)            | Re-run `aws login` when S3 calls fail with expired credentials; production never uses it                                                                                                                                                                                                                                    | Phase 10 (IAM)                   |
| X8  | Making `public/*` readable needs a bucket policy; the setup tool's safety check blocked applying a policy that grants public access            | You decide: apply the `public/*` read policy now (simplest), or go straight to CloudFront + OAC. Until then, images are uploaded and stored correctly but not viewable anonymously                                                                                                                                          | Phase 0 (remaining), Phase 10    |
| X9  | Credentials were shared in a chat transcript                                                                                                   | Demo credentials only. Live Campay keys, EmailJS private key and AWS keys go straight into `.env` or a secret manager; rotate the demo ones before going live                                                                                                                                                               | Phase 10                         |
