# Implementation Plan

**Revision 4 — 2026-11-12** (the store sells **books**; binding frontend design decisions in **§11**). Revision 3: storage on AWS S3, Campay demo limits, email-first notifications via EmailJS.

> **Any frontend work (storefront or admin) MUST follow §11.** Read it before creating a page, component, style or seed data. Covers **every** item in `docs/01-product-and-architecture-audit.md`: all blueprint stories (S), gaps (G), Must/Should/Could features (F), UX rules (U), defects (D), architecture decisions (R) and setup findings (X). **§7 maps every ID to its phase.**

Each phase is a **vertical slice**: backend and frontend ship together, and the phase ends with something a person can click through end to end. Frontend tasks describe _behaviour and screens_; layout and visuals follow §11.

**Estimates** assume one experienced full-stack developer. Two developers can split backend and frontend within a phase and finish it in roughly 60% of the time.

---

## 1. Releases and phases

| Release      | #   | Phase                                                                                        | Main services                    | Est.     | Delivers (audit IDs)                                |
| ------------ | --- | -------------------------------------------------------------------------------------------- | -------------------------------- | -------- | --------------------------------------------------- |
| **R1 — MVP** | 0   | Foundation (mostly done)                                                                     | all                              | 3 d left | D1–D10, R1, R8 (health), R9 (dev), X1, X2           |
|              | 1   | Identity, access & i18n                                                                      | auth, gateway                    | 1 wk     | S1, G6, G12, F01, F02, F12, F24 (writer), R3, U3    |
|              | 2   | Catalog, variants & media                                                                    | product, gateway                 | 2 wk     | S2 (catalog), G7, F15, F16 (basic), F24, R7, U1, U2 |
|              | 3   | Inventory & bulk import                                                                      | product                          | 1 wk     | S2 (bulk), G8, G9, F10, F11, F24                    |
|              | 4   | Locations, shipping & address book                                                           | order                            | 1 wk     | S3 (shipping), G10, G11, F07, F08, F24              |
|              | 5   | Cart, checkout & orders                                                                      | order, product                   | 1.5 wk   | S3 (checkout), G1, G2, G3, F03, F04, R4, U4         |
|              | 6   | Payments (Campay MoMo/OM)                                                                    | payment, order                   | 1.5 wk   | S4, G4, G5, F05, F06, R5, U5                        |
|              | 7   | Events & admin notifications                                                                 | notification + producers         | 1 wk     | S6, F13, F17 (email channel), R2, X6                |
|              | 8   | Live chat (WebSocket ↔ gRPC bidi)                                                            | messaging, gateway               | 1.5 wk   | S5, F14, F21 (typing), R6                           |
|              | 9   | Admin operations, customers, dashboard & audit viewer                                        | order, auth, product, gateway    | 1.5 wk   | F09, F20, F24 (viewer), F33                         |
|              | 10  | Hardening & launch                                                                           | all                              | 1.5 wk   | R8 (full), R9 (prod), X3, X4, U1 (budget)           |
| **R2**       | 11  | Customer notifications (email now, SMS/WhatsApp-ready), back-in-stock, chat offline fallback | notification, messaging, product | 1.5 wk   | F17, F21 (offline), F22                             |
|              | 12  | Promotions & free-shipping thresholds                                                        | order                            | 1 wk     | F18, F19                                            |
|              | 13  | Search, receipts & canned replies                                                            | product, order, messaging        | 1.5 wk   | F16 (typo tolerance), F21 (canned), F23             |
| **R3**       | 14  | Reviews, ratings & wishlist                                                                  | product, order                   | 1 wk     | F27, F28                                            |
|              | 15  | Flash sales & PWA                                                                            | product, frontend                | 1 wk     | F30, F31                                            |
|              | 16  | Cash on delivery, pickup points & refunds                                                    | order, payment                   | 2 wk     | F25, F26, F29                                       |
|              | 17  | Delivery rider workflow                                                                      | order, auth, gateway             | 1.5 wk   | F32                                                 |

**Totals (one developer):** R1 ≈ 14 weeks · R2 ≈ 4.5 weeks · R3 ≈ 6 weeks (each release includes ~0.5 week of release hardening) · **≈ 24.5 weeks overall.**

Release gates: R1 ships after Phase 10. R2 and R3 each end with a **release checklist**: full E2E suite green, security review of the new surfaces, FR/EN strings complete, migrations rehearsed on a Neon branch, rollback plan.

---

## 2. Cross-cutting conventions (from Phase 1 onward)

- **Contracts:** gRPC contracts live in `packages/proto/protos/*.proto`; run `pnpm proto:gen` after any edit. REST payloads are validated with **zod schemas in a new `packages/contracts`**, shared by the Next.js forms and the gateway (one source of truth for validation and types).
- **gRPC controllers:** while a service implements only part of its contract, use per-method `@GrpcMethod(SERVICE_NAME)`; the generated class decorator requires every RPC (X1).
- **Data ownership:** a service reads and writes only its own Postgres schema; no cross-schema relations (R1).
- **Money:** integer XAF everywhere (`Int` in DB, `int64` in proto, `number` in TS) (U2).
- **IDs:** UUIDv7 (time-ordered, index friendly).
- **Errors:** services throw gRPC status codes; one gateway exception filter maps them to HTTP (`INVALID_ARGUMENT→400`, `UNAUTHENTICATED→401`, `PERMISSION_DENIED→403`, `NOT_FOUND→404`, `ALREADY_EXISTS`/`FAILED_PRECONDITION→409`, `RESOURCE_EXHAUSTED→429`, `UNAVAILABLE→503`, `DEADLINE_EXCEEDED→504`). Every unary gRPC call has a deadline (`GRPC_DEADLINE_MS`, 15 s); streams have none. Errors may carry a stable `code` (and per-field codes) next to the English message (D3); clients switch on the code.
- **Observability (R8):** log through `logger` from `@repo/observability` (pino JSON, never `console.log` in services); the correlation id travels in the `x-correlation-id` gRPC metadata and AMQP header and is stamped on outbox rows automatically; every `main.ts` imports `@repo/observability/register` first.
- **Idempotency:** every write that can be retried (checkout, payment initiate, webhooks, event consumers, refunds) carries an idempotency key that is unique in the DB.
- **Audit log (F24):** every admin mutation writes an `AuditLog` row (actor, action, entity, before/after) **in the same transaction as the change**, in the owning service's schema. The viewer (Phase 9) merges them through the gateway.
- **i18n (F01):** every user-facing string goes through `next-intl` (FR default, EN). Backend messages (SMS, email, notifications) are templated per locale.
- **Database workflow:** local development runs on Postgres in Docker (`pnpm infra:up`; same major version as Neon); CI and production run on Neon. Migrations are created on the local database or a Neon **branch**, reviewed, then applied with `prisma migrate deploy`; CI runs `prisma migrate status` after applying (X2).
- **Testing:** Vitest (with SWC for Nest decorators) for unit and integration tests; integration tests run against a **Neon branch per CI run**; Playwright E2E from Phase 5. Money, stock and payment logic always gets tests. CI (`.github/workflows/ci.yml`): lint, typecheck, build, unit tests and `pnpm audit --audit-level high` on every push; integration tests on a throwaway Neon branch and Playwright E2E against the fake Campay when their repository variables are set.
- **Frontend design (binding):** storefront and admin follow §11 (colours, type, layouts, section order, admin page shapes, image sources). A screen that departs from §11 needs the change written into §11 first.
- **Definition of done (every phase):** lint + typecheck + tests green in CI, migrations committed, `.env.example` updated, FR and EN strings present, UX rules U1–U5 checked on the new screens, new screens checked against §11, demo script in the PR.

---

## 3. Release 1 — MVP (Phases 0–10)

### Phase 0 — Foundation

**Done**

- Turborepo + pnpm workspace; shared `tsconfig` and `eslint-config` (D1, D10).
- `packages/proto`: 6 contracts; typed NestJS interfaces generated with `ts-proto` via `buf`.
- `packages/database`: Prisma 7 schema, one Postgres schema per service (R1); pg adapter; client factory.
- 6 gRPC microservices + gateway scaffolded; one parameterised Dockerfile + Next.js Dockerfile; compose with Redis and RabbitMQ; `.env.example` (D2–D7, D9).
- Neon dev project linked (`neon.ts`); pooled/unpooled URLs wired (D8); initial migration applied and verified (19 tables, 32 indexes, 11 FKs, 9 enums).
- First end-to-end database path: `GET /api/categories` → gateway → gRPC → product-service → Prisma → Neon (tested).
- **File storage on AWS S3** (R7): `packages/storage` (presigned POST uploads with S3-enforced type and size limits, presigned downloads, server-side put/get); bucket CORS for `localhost:3000`; `next.config.ts` allows images from the bucket. End-to-end test passed (upload, tampered type rejected, oversize rejected, CORS, private read, cleanup).
- **Campay demo** credentials configured and verified (token + balance); `CAMPAY_TEST_AMOUNT_XAF=25` for the 10–25 XAF demo limit (R5).
- **EmailJS** service ID and public key configured and verified as valid.

**Remaining**

- **You:** add the generic `EMAILJS_TEMPLATE_ID` to `.env` (X6). (Done: EmailJS non-browser access + private key; `public/*` read policy, X8.)
- Backend: gRPC health-check service on each microservice; gateway `/api/health/ready` that checks them (R8); gateway gRPC → HTTP exception filter.
- Frontend: UI kit (shadcn/ui on Tailwind) themed with the §11.2 tokens and the Inter font (§11.3), `next-intl` with FR/EN message files, TanStack Query, react-hook-form + zod; route groups `(shop)`, `(auth)`, `(account)`, `admin` with placeholder layouts; `formatXaf()` helper (U2).
- DevOps: first git commit; GitHub Actions running `pnpm build lint typecheck test` with the Turbo cache; a Neon branch per CI run; `prisma migrate status` check (X2).

**Exit:** `pnpm dev` runs everything; CI is green; health endpoints report every service.

---

### Phase 1 — Identity, access & i18n

**Backend**

- `auth-service`: Register (phone + password, optional email), Login (phone or email), Refresh (rotation with reuse detection), Logout, GetUser; argon2id hashing (S1, F02).
- Gateway: `/api/auth/*`; tokens in httpOnly cookies; global JWT guard with **local verification** + `@Roles()` decorator (R3, F12); CSRF protection (SameSite=Lax + required custom header on mutations); rate limiting on auth routes (`@nestjs/throttler`, Redis store).
- Staff management RPCs: invite staff, change role, deactivate (roles: ADMIN, INVENTORY_MANAGER, SUPPORT_AGENT, CUSTOMER) (G6).
- **Audit log writer** pattern (F24): `AuditLog` model in `auth` (role changes, deactivations); the same shape is reused by every service.
- Seed script for the first ADMIN.
- `packages/contracts`: zod schemas for auth payloads, including the Cameroon phone rule (U3).

**Frontend**

- Sign-up, sign-in, sign-out; `+237` phone input with 9-digit validation (U3).
- Session: current user read server-side once and provided to client components.
- Route protection: `(account)` requires login; `admin` requires a staff role (also enforced by the gateway); each admin menu item shown per role.
- Language switcher (FR/EN), stored on the user profile; all strings in message files (F01, G12).
- App shell: storefront announcement bar, header and footer (§11.4), admin sidebar + top bar (§11.6), basic staff list (invite / change role).

**Data & contracts:** `auth.AuditLog`; proto: staff RPCs (`ListStaff`, `InviteStaff`, `SetRole`, `SetActive`).
**Exit:** a customer registers in French or English; an admin reaches `/admin`; a SUPPORT_AGENT cannot reach inventory APIs (403); token reuse after rotation revokes the session family (tested).

---

### Phase 2 — Catalog, variants & media

**Backend**

- `product-service`: Category CRUD (tree, slug; seeded with the §11.8 book tree); Product CRUD with **variants** (F15). **A product is a book (the work); a variant is an edition** (format × language) with its own **ISBN-13 as SKU**, optional price override, stock and low-stock threshold (§11.8). A book with one edition has one variant.
- `ListProducts` (category filter, in-stock filter, pagination) with **basic search** via Postgres full-text (`tsvector` generated column + GIN index) (F16 basic); `GetProduct` by id or slug; `GetProductsByIds` / `GetVariantsByIds` (batch, used by cart and orders).
- Gateway: public `GET /api/categories`, `/api/products`, `/api/products/:slug`; admin `POST/PATCH` endpoints; `POST /api/admin/uploads/sign` returns an S3 presigned POST from `@repo/storage` (`public/products` or `public/categories`), and the product stores the resulting public URL (R7, G7); HTTP cache headers on public catalog endpoints.
- Audit log entries for price changes and product activation (F24).

**Frontend**

- Storefront (layouts in §11.4–§11.5): home page with every R1 section of §11.4; category page with filters (category, author, language, format, price, availability); search box (title, author, ISBN); product page with cover gallery, **edition picker** (format and language chips; price and stock update per edition), price in FCFA (U2), stock badge ("In stock / Only 3 left / Out of stock").
- **Demo catalogue seed** (§11.9): script that loads ~300 real books across the §11.8 categories from Open Library (metadata + covers copied once into S3 `public/products/`), plus Unsplash photos for hero and banners. Prices and stock are generated and flagged as demo data.
- Optimised images (AVIF/WebP, responsive sizes) (U1); Cache Components (`"use cache"`) for catalog pages, revalidated when the admin edits a product.
- Admin (page shapes in §11.6): category tree manager; book list (search by title/author/ISBN, filter); book create/edit form (details page shape) with an editions table and multi-image upload (drag and drop, progress, reorder); activate/deactivate.

**Data & contracts (schema change from the scaffold):** new `catalog.ProductVariant`; `sku`, stock fields and `lowStockThreshold` move from `Product` to the variant; book fields on `Product`: `subtitle`, `authors String[]`, `publisher`, `publishedYear`, `pageCount`; on the variant: `format` (enum `PAPERBACK`, `HARDCOVER`, `POCKET`), `language` (ISO 639-1, e.g. `fr`, `en`), `isbn13` (unique, used as SKU); `StockMovement` and `StockReservation` reference `variantId`; `catalog.AuditLog`; search index over title, subtitle, authors and ISBN. Proto: `Product.variants`, book fields, `ReserveLine.variant_id`.
**Needed first:** public read of `public/*` in place (X8), so uploaded images display.
**Exit:** the admin creates a book with 2 editions (French paperback, English hardcover) and a cover; customers find it by title, author, ISBN and category and see per-edition stock; the home page renders from seeded data.

---

### Phase 3 — Inventory & bulk import

**Backend**

- `AdjustStock` per variant with reasons (RESTOCK / CORRECTION / DAMAGE / RETURN), each writing a `StockMovement` and an audit entry (G9, F10, F24).
- Low-stock detection after every stock change (`available <= lowStockThreshold`); recorded now, published as an event in Phase 7.
- Bulk import (G8, F11):
  1. Admin downloads a **CSV template**: one row per variant (`book_handle, title, subtitle, authors, publisher, published_year, page_count, description, isbn13, format, language, price_xaf, stock_quantity, low_stock_threshold, image_urls`; `authors` separated by `;`). One row per edition; rows sharing a `book_handle` become one book. ISBN-13 checksum validated per row.
  2. The browser uploads the file to S3 `private/imports/` with a presigned POST (CSV/JSON only, ≤ 20 MB); `StartBulkImport(categoryId, fileKey, dryRun)` creates a job.
  3. Worker streams the file from S3 (`getObject` + `csv-parse`; JSON array also accepted), validates every row with the shared zod schema, **upserts by SKU** in batches of 500 per transaction (re-uploading restocks instead of duplicating), writes `BULK_IMPORT` movements. Image URLs in the sheet must point at `public/products/` (uploaded through the admin) or are rejected per row.
  4. Writes the error report (row number + reason) to `private/import-reports/` and updates job progress; the admin downloads it through a 5-minute presigned link.
     The worker runs in-process in this phase and moves onto the RabbitMQ work queue in Phase 7 without an API change.

**Frontend**

- Admin inventory page: per-variant table (on hand / reserved / available / threshold), inline restock and adjust with a reason, movement history drawer.
- Bulk import wizard: choose category → download template → upload → **dry-run preview** (valid vs. invalid rows) → confirm → progress bar → summary + downloadable error report.

**Exit:** a 5,000-row CSV with 20 bad rows imports 4,980 variants and reports the 20 errors; re-importing the same file changes only the intended stock.

---

### Phase 4 — Locations, shipping & address book

**Backend**

- Seed the Cameroon location tree under a root **Cameroon (COUNTRY)** node: 10 regions → 58 divisions → sub-divisions → main cities. Quarters are added by the admin where rates differ (e.g. Douala and Yaoundé).
- `ListLocations(parentId)` for cascading selects; admin location CRUD (add city/quarter).
- `UpsertShippingRate` on any tier, including the **national default** on the COUNTRY node, with ETA days (F08, G11); audit entries (F24).
- `GetShippingQuote(address)`: walk quarter → city → sub-division → division → region → country and return the first rate found and which tier matched. Exhaustively unit-tested (money path).
- Address book RPCs (F07): list, create, update, delete, set default.

**Frontend**

- Admin shipping manager: location tree showing the effective fee at each node (inherited vs. set), inline edit, "set for all cities in this division".
- Checkout address component: Region → Division → Sub-division (optional) → City → Quarter (pick from the tree or type) + **landmark** + recipient name and phone (G10, U3); live shipping quote as the address is filled.
- Account address book (save, edit, set default).

**Data & contracts:** `COUNTRY` added to `LocationLevel`; `orders.Address`; `orders.AuditLog`.
**Exit:** Douala = 1 500, Bonamoussadi = 1 000, national default = 3 000 FCFA; each address gets the right quote and ETA.

---

### Phase 5 — Cart, checkout & orders

**Backend**

- Cart in `order-service` (F03, G1): guest cart keyed by an httpOnly `guest_token` cookie, user cart by user id, **merged on login**; lines reference **variants**; prices always re-read from `product-service`, never trusted from the client.
- `Checkout(userId, address, idempotencyKey)`:
  1. Load the cart and batch-fetch current variants.
  2. Quote shipping.
  3. Create the order in `PENDING_PAYMENT` with item and address **snapshots**.
  4. `ReserveStock` (15-min TTL, conditional update, all or nothing) (G3, R4).
  5. Clear the cart.
     The same idempotency key returns the same order.
- Order status machine with `OrderStatusHistory` (G2).
- Sweepers: product-service releases expired reservations; order-service moves unpaid orders past their TTL to `EXPIRED`. Both use `SKIP LOCKED`.
- Customer order APIs: list mine, get one (ownership enforced at the gateway).

**Frontend**

- Add to cart (optimistic) with the variant picker; cart drawer/page with quantity changes and stock warnings.
- Shipping fee estimate and total visible **before login** (U4).
- Checkout: address step (Phase 4 component or a saved address) → **review step with subtotal + shipping fee + total** → "Pay" (Phase 6).
- "My orders" list and order detail with **status timeline** (F04); order number shown everywhere (U4).
- Playwright E2E starts: browse → cart → checkout.

**Data & contracts:** `CartItem.variantId`; `OrderItem.variantId` + variant label snapshot; order number sequence.
**Exit:** two customers race for the last unit and only one reserves it; an abandoned checkout frees its stock after 15 minutes.

---

### Phase 6 — Payments (Campay sandbox, MoMo & OM)

**Backend**

- `payment-service` Campay client (plain `fetch`, no SDK): token caching, `collect`, `transaction status` (S4, R5).
- `InitiatePayment(orderId, channel, phone, idempotencyKey)`: verify the order is `PENDING_PAYMENT` and its amount; create `Payment(PENDING)`; call `collect` with `external_reference = payment.id`; return the USSD code (G4).
- **Demo amount rule (R5):** the demo account accepts only 10–25 XAF, so when `CAMPAY_TEST_AMOUNT_XAF` is set the service charges that amount and stores it as `chargedXaf` next to the order total (`amountXaf`); verification compares Campay's amount with `chargedXaf`. Startup fails if a test amount is set while `CAMPAY_BASE_URL` is the live API. The payment screen shows a "TEST MODE — 25 FCFA will be charged" banner.
- **Webhook:** `GET /api/webhooks/campay` on the gateway → gRPC → verify the JWT signature with `CAMPAY_WEBHOOK_KEY` → **re-query the status from Campay** → idempotent state transition.
- **Polling fallback** with backoff for payments still pending; `EXPIRED` after the window.
- On success: order → `PAID`, `CommitReservation` (on-hand decremented, `SALE` movement). On failure: the order stays payable until its TTL.
- **Late success** after the reservation expired: re-reserve if available, otherwise mark the order for refund and alert the admin (G5).
- Initially order-service is updated by a direct gRPC call; Phase 7 moves this onto the `payment.succeeded` event.
- Local development: cloudflared/ngrok tunnel to the gateway for webhooks (documented in the README).

**Frontend**

- Payment step: MTN MoMo / Orange Money selector **auto-selected from the phone prefix** (F05), with an editable payer phone (can differ from the account phone).
- **Payment waiting screen** (F06): "Approve the payment on your phone" + USSD code + countdown; status polled every 3 s (switches to push in Phase 7).
- Separate screens for success (order number, next steps), failed (retry / switch operator) and expired (restart payment) (U5).

**Data & contracts:** `Payment.chargedXaf`; proto `Payment.charged_xaf`.
**Exit:** a sandbox payment (25 XAF test charge) with each operator moves the order to PAID automatically, both by webhook and by polling with webhooks disabled; replaying a webhook changes nothing.

---

### Phase 7 — Events & admin notifications

**Backend**

- RabbitMQ topic exchange `ecommerce.events`; outbox table + relay in product, order and payment, written in the same transaction as the state change (R2).
- Events: `order.created`, `order.status_changed`, `payment.succeeded`, `payment.failed`, `stock.low`, `stock.out`, `import.completed`; the Phase 6 order update moves onto `payment.succeeded`; the bulk-import worker moves onto its work queue.
- `notification-service`: consumes events → stores a `Notification` per staff recipient (routed by role; `dedupeKey` for idempotency) → pushes on the `Subscribe` gRPC server stream (S6, F13).
- Gateway: Socket.IO namespace `/admin` (cookie-authenticated, staff only) relays notifications; namespace `/me` pushes payment and order status to the customer.
- **Email channel (EmailJS REST API, server-side)** in notification-service: one generic template (`to_email`, `subject`, HTML body), FR/EN content rendered by the service, send log with retries. Admins receive new-order, payment and low-stock emails behind a per-user preference. Mind the EmailJS plan's monthly quota; the channel layer lets a different provider replace it without touching the triggers.

**Frontend**

- Admin notification bell: unread badge, dropdown, real-time toasts for new orders and payments, low-stock items linking to inventory, "mark all read".
- Notification centre page with filters.
- Payment waiting screen and order page switch from polling to push (polling stays as fallback).

**Data & contracts:** `Outbox` table in `catalog`, `orders`, `payments`.
**Exit:** a sandbox payment shows a toast to every connected admin within 2 s; stopping notification-service for a minute loses no notifications.

---

### Phase 8 — Live chat (WebSocket ↔ gRPC bidirectional stream)

**Backend**

- `messaging-service`: implements the `Connect` bidi stream; persists conversations and messages; Redis pub/sub across replicas; typing indicator and presence in Redis with TTL (F21 typing); `client_message_id` dedupe; unread counts via `ConversationRead` (S5, R6).
- Context: a conversation can be started from a **product or an order** (F14); the service fetches product or order details over gRPC and attaches them.
- Agent operations: `ListConversations` (open / mine / unassigned), `AssignConversation`, `CloseConversation`.
- Gateway: Socket.IO namespace `/chat`; handshake auth; **one gRPC bidi stream per socket**, opened on connect and closed on disconnect; the gateway stamps `user_id`/`role`; Socket.IO Redis adapter; per-user rate limit on sends.

**Frontend**

- Customer: "Chat with us" on the product page and on the order page → chat widget (stays open across pages, reconnects automatically, sending/sent/read states, typing indicator); history under "My messages".
- Admin support inbox: conversation list (unassigned / mine / all, unread badges, product or order thumbnail), conversation pane, assign to me / to an agent, close, context sidebar (product, customer's recent orders).

**Data & contracts:** `Conversation.orderId`; proto: `StartConversation.order_id`, `Conversation.order_id`.
**Exit:** a customer and an agent chat in real time; restarting one gateway instance reconnects both sides with no lost or duplicated messages.

---

### Phase 9 — Admin operations, dashboard & audit viewer

**Backend**

- Admin order queries (filter by status, date, region; search by order number or phone); guarded status transitions (`PAID → PROCESSING → SHIPPED → DELIVERED`; cancel returns stock) with audit entries (F09, F24).
- **Customers (F33).** Every customer account (role `CUSTOMER`) is a customer, whether or not they have bought; checkout requires an account (Phase 5), so every buyer is in the list. No cross-service join:
  - `auth-service`: `ListCustomers(search, page)` (name, phone, email, language, signed-up date) and `GetCustomer(id)`.
  - `order-service`: `orders.CustomerStats` (userId, ordersCount, totalSpentXaf, lastOrderAt), updated in the same transaction as an order becoming `PAID` (and on refund in Phase 16); `ListBuyers(sort, page)` ordered by total spent or last order; `GetCustomerStatsByIds` for a page of users.
  - Gateway: the **All customers** view pages through auth and attaches stats by batch; the **Buyers** view pages through order-service and attaches names by batch. Visible to ADMIN and SUPPORT_AGENT only; phone and email are personal data (Phase 10 privacy review).
- Dashboard aggregations (F20): revenue and orders per day, top products, sales by region, low-stock count, payment success rate.
- Audit log viewer API: the gateway merges `ListAuditLog` from each service, sorted by time, filterable by actor, entity and date (F24).

**Frontend**

- Admin orders (index + details shapes, §11.6): table with saved-view tabs + detail page (items with editions, address with landmark, payment info, status history), status actions, **printable packing slip**.
- Admin customers (index + details shapes, §11.6): tabs **All customers · Buyers · Never ordered**, search by name, phone or email, columns name, phone, orders, total spent, last order, signed up; details page with contact info and language, stat cards (orders, total spent, average basket), order history linking to each order, saved addresses, link to their chat conversations.
- Dashboard as the admin home (§11.6): "To do" cards first, then KPI tiles, revenue chart, top books, low-stock list, recent orders.
- Audit log viewer.

**Data & contracts:** `orders.CustomerStats`; proto: auth `ListCustomers`, `GetCustomer`; order `ListBuyers`, `GetCustomerStatsByIds`.
**Exit:** an order goes from placement to DELIVERED entirely from the admin, and every step appears in its history and in the audit log; a customer's details page shows the same order count and total as their order history. **New-employee test (§11.6):** a staff member who has never seen the admin completes the three test tasks without help.

---

### Phase 10 — Hardening & launch

**Backend / platform**

- Observability (R8): pino JSON logs with a correlation id (gateway → gRPC metadata → events); OpenTelemetry traces; uptime and error-rate alerts.
- Security review: auth, IDOR on orders/chats/addresses, webhook spoofing, upload restrictions, rate limits, secret management, dependency audit; internal gRPC reachable only on the private network (mTLS optional).
- Load test the critical paths: catalog browsing, checkout, a burst of payment webhooks, 1,000 concurrent chat sockets.
- **Production Neon project in eu-central-1 (Frankfurt)** (R9): create it, apply migrations with `migrate deploy`, run the seeders, point production at it; host the services in the same region.
- Backups and recovery: Neon point-in-time restore drill; migration runbook covering X2.
- Image size: prune the Prisma CLI from production images, target under 250 MB per service (X3); set `sslmode=verify-full` explicitly (X4).
- Production deploy target (e.g. a single VM with compose, Fly.io or Railway; Kubernetes is not needed at this scale) + HTTPS + production webhook URL.
- **Campay live:** live credentials into the production secret store, `CAMPAY_BASE_URL` → live API, `CAMPAY_TEST_AMOUNT_XAF` **unset**; rotate the demo credentials shared in chat (X9).
- **S3 for production (R7, X7):** CloudFront with Origin Access Control in front of the bucket, `S3_PUBLIC_BASE_URL` → CloudFront domain, public bucket policy removed; dedicated least-privilege IAM role/user (`s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` on the bucket only); production domain added to bucket CORS; lifecycle rule deleting `private/imports/` and `private/import-reports/` after 30 days.

**Frontend**

- Performance budget (U1): Lighthouse ≥ 90 on mobile over a throttled 3G profile; JS budget per route.
- Accessibility pass (keyboard, contrast, labels); SEO (metadata, sitemap, product structured data).
- Legal pages in FR/EN: terms, privacy (Cameroon's 2024 personal data protection law), returns policy; error and empty states everywhere.
- Full Playwright suite in CI.

**Exit:** production smoke test with a real small MoMo payment and a real OM payment; rollback rehearsed. **Release 1 ships.**

---

## 4. Release 2 — Should-haves (Phases 11–13)

### Phase 11 — Customer notifications (email now, SMS/WhatsApp-ready), back-in-stock, chat offline fallback

**Backend**

- `notification-service` customer channels (F17): **email via EmailJS** (built in Phase 7) is the active channel; SMS/WhatsApp plug into the same channel interface when a provider is chosen. FR/EN templates, per-customer preferences and opt-out, delivery log with retries.
- Customer email address: optional at sign-up (F02), so checkout asks for it (optional, pre-filled) "to receive order updates"; stored on the user.
- Triggers: `order.status_changed` (confirmed, shipped, delivered), `payment.succeeded` / `payment.failed` → email in the customer's locale (and SMS once enabled).
- Back-in-stock (F22): customers subscribe to an out-of-stock variant; product-service emits `stock.restocked` when available goes from 0 to above 0; notification-service emails subscribers once, then clears the subscription.
- Chat offline fallback (F21): if an agent replies while the customer has no active socket for N minutes, send an email (SMS later) with a link back to the conversation.

**Frontend**

- Checkout: optional email field "to receive order updates".
- "Notify me when available" on out-of-stock variants (email pre-filled when logged in).
- Account notification preferences (email now; SMS / WhatsApp appear when enabled; per type).
- Admin: message log (sent / failed / retried) per order.

**Data & contracts:** `notifications.CustomerChannelPreference`, `notifications.StockSubscription`, `notifications.OutboundMessage`; event `stock.restocked`.
**Exit:** shipping an order emails the customer in their language; restocking a variant notifies its subscribers exactly once. SMS/WhatsApp is enabled by adding the provider adapter only (decision §8).

---

### Phase 12 — Promotions & free-shipping thresholds

**Backend**

- Promo codes (F18) in `order-service`: fixed amount, percentage (with an optional cap), or free shipping; validity dates, minimum order, total and per-customer usage limits, optional category restriction.
- Validated at checkout and **snapshotted on the order** (code, discount); redemption recorded in the checkout transaction so limits hold under concurrency.
- Free-shipping threshold per zone (F19): `freeAboveXaf` on shipping rates, inherited down the tree like the fee itself; the quote returns the remaining amount needed.

**Frontend**

- Checkout review: promo code field with clear error messages (expired, minimum not met, already used); discount line in the summary.
- Cart banner: "Add 3 500 FCFA more for free delivery to Douala".
- Admin: promotions list, create/edit, usage statistics; free-shipping threshold field in the shipping manager.

**Data & contracts:** `orders.Promotion`, `orders.PromotionRedemption`, `Order.discountXaf` + `promoCode`, `ShippingRate.freeAboveXaf`.
**Exit:** a code limited to 100 uses cannot be redeemed a 101st time even under concurrent checkouts; the free-delivery banner updates as the cart changes.

---

### Phase 13 — Search, receipts & canned replies

**Backend**

- Typo-tolerant search (F16): `pg_trgm` similarity combined with full-text ranking; suggestions endpoint (top products and categories while typing); synonyms/accents handled (FR and EN).
- Receipts/invoices (F23): receipt data endpoint for paid orders (seller details, items, shipping, discount, payment reference).
- Canned replies (F21) in `messaging-service`: CRUD, per-locale text, shortcuts.

**Frontend**

- Search bar with live suggestions; search results page with filters; "did you mean…".
- Printable receipt page (print stylesheet) with a "Download PDF" action, linked from the order page and the confirmation email.
- Support inbox: canned replies picker (`/` shortcut); admin page to manage canned replies.

**Data & contracts:** trigram GIN indexes in `catalog`; `messaging.CannedReply`.
**Exit:** "telefone samsng" finds Samsung phones; a paid order has a downloadable receipt; an agent inserts a canned reply in two keystrokes. **Release 2 ships** after the release checklist.

---

## 5. Release 3 — Could-haves (Phases 14–17)

### Phase 14 — Reviews, ratings & wishlist

**Backend**

- Reviews (F27) in `product-service`: rating 1–5 + text, **only for customers who received the product** (checked against order-service by gRPC); moderation states (pending / published / rejected); cached average and count on the product.
- Wishlist (F28) in `order-service`: add/remove variant, list; shown with current price and stock.

**Frontend**

- Product page: rating summary, review list, "write a review" from delivered orders.
- Wishlist heart on product cards and the product page; wishlist page; move to cart.
- Admin: review moderation queue.

**Data & contracts:** `catalog.Review` (+ rating aggregates on `Product`), `orders.WishlistItem`; order RPC `HasReceived(userId, productId)`.
**Exit:** only verified buyers can review; a rejected review never appears publicly.

---

### Phase 15 — Flash sales & PWA

**Backend**

- Scheduled prices (F30): `PriceSchedule` (variant or category, sale price or %, start, end); the effective price is computed at read time; cart and checkout always use the effective price at checkout time; audit entries.

**Frontend**

- Strikethrough price, "-20%" badge, countdown on sale items; a "Flash sales" collection page.
- PWA (F31): web app manifest, install prompt, service worker caching the app shell and recently viewed catalogue pages, offline page; never caches cart, checkout or payment.
- Admin: schedule a sale (pick variants or a category, set dates), preview.

**Data & contracts:** `catalog.PriceSchedule`.
**Exit:** a sale starts and ends at the scheduled minute with no deploy; the installed app opens offline and shows cached products.

---

### Phase 16 — Cash on delivery, pickup points & refunds

**Backend**

- Cash on delivery / pay on pickup (F25): **disabled by default**; enabled per zone in the shipping manager. A COD order is confirmed without online payment, reserves stock until delivery, and payment-service records a `CASH` payment that is marked collected by the admin (or rider, Phase 17). Collected-cash reconciliation report.
- Pickup points (F26): `PickupPoint` attached to a location (address, opening hours, fee, active); the quote supports "deliver to pickup point".
- Refunds (F29): `Refund` in payment-service (full or partial, reason, actor), executed via the Campay disbursement API to the payer's number (demo payouts: 10–25 XAF, same test-amount rule as Phase 6), with status tracking and an idempotency key; emits `payment.refunded` → order → `REFUNDED` (full refund) + stock return option; customer notified. Manual refunds (outside Campay) can also be recorded.

**Frontend**

- Checkout: "Pay on delivery" option when enabled for the zone; "Pick up at a relay point" option with a list/map of points.
- Order page: refund status.
- Admin: COD settings per zone, cash collection marking, reconciliation report; pickup point manager; refund action on the order page (with confirmation and amount).

**Data & contracts:** `PaymentChannel.CASH`; `payments.Refund`; `orders.PickupPoint`, `Order.pickupPointId`, `ShippingRate.codEnabled`; event `payment.refunded`.
**Decisions needed first:** enable COD or not (business decision); Campay disbursement access (R5).
**Exit:** a sandbox refund returns money to the payer and the order shows REFUNDED; COD stays invisible until enabled for a zone.

---

### Phase 17 — Delivery rider workflow

**Backend**

- `RIDER` role in auth (G6); `Delivery` in order-service (order, rider, status `ASSIGNED → PICKED_UP → DELIVERED / FAILED`, failure reason, proof).
- Admin assigns orders to riders; riders update status; **proof of delivery** with a one-time code the customer gives the rider (shown on the customer's order page and emailed; SMS once enabled) and an optional photo upload to S3 `private/delivery-proofs/`.
- `delivery.status_changed` event → customer email and admin notification; COD collection marked on delivery (Phase 16).

**Frontend**

- Rider mobile web view (installable with the Phase 15 PWA): today's deliveries, address with landmark and recipient phone (tap to call), pick-up and delivered buttons, enter the customer's code, photo proof.
- Customer order page: rider status and name.
- Admin: assign/reassign riders, delivery board by status.

**Data & contracts:** `Role.RIDER`; `orders.Delivery`; event `delivery.status_changed`.
**Decision needed first:** proof-of-delivery method (code only, or code + photo).
**Exit:** an order goes from SHIPPED to DELIVERED through the rider view, confirmed by the customer's code. **Release 3 ships** after the release checklist.

---

## 6. When the UI/UX designs arrive

The design direction is now set by references (§11). If detailed mock-ups arrive later, they refine §11 and the rules below apply.

- **Will change:** frontend tasks per phase (screens, components, flows), the route map (§9), possibly the order of frontend work inside a phase.
- **May change:** proto/REST fields (a design may show data the contracts don't carry yet), phase estimates.
- **Should not change:** service boundaries, the event model, payment and reservation logic, data ownership.

Process: map every design screen to a route, a phase and the feature IDs it serves; list the data each screen needs; diff that against the contracts. Contract changes are made in the phase that owns them.

## 7. Traceability matrix — every audit item → phase

| ID     | Item                                                                     | Phase(s)                                  | Status                                                            |
| ------ | ------------------------------------------------------------------------ | ----------------------------------------- | ----------------------------------------------------------------- |
| S1     | Sign up / log in; identity for the gateway                               | 1                                         | ✅ Backend (Phase 1: register/login/refresh/logout, argon2id); screens ✅ (T1b: sign-in, sign-up, change password) |
| S2     | Categories, products, bulk upload, browsing                              | 2, 3                                      | Browsing ✅ (home, category pages with filters, search, product page; Phase 2); admin catalogue ✅ (category tree manager, book list with saved views, book form with editions + image upload; Phase 2); bulk import ✅ (backend + import wizard; Phase 3) |
| S3     | Five-tier address, shipping fees, fee on the bill                        | 4, 5                                      | ✅ Phase 4: Cameroon tree, rates, quote, address book, address form with live quote, admin shipping manager; fee and total on the cart and the checkout review (Phase 5, T5b) |
| S4     | MoMo / OM via Campay sandbox                                             | 6                                         | 🟡 Phase 6 T6a backend + T6b screens; Playwright pays through a fake Campay to PAID; real Campay sandbox run through the site 2026-12-28 (CMD-00591/592, by polling: failed, then PAID by MTN and Orange); opt-in sandbox spec `e2e/campay-sandbox.e2e.ts`. Left for the owner: the webhook over a public URL and live payments (runbook §4) |
| S5     | Live chat, WebSocket ↔ gRPC bidi                                         | 8                                         | Backend ✅ (T8a: messaging-service Connect stream, gateway /chat, REST for My messages and the support inbox; two-gateway restart verified with no lost or duplicated message); UI ✅ (T8b: customer widget mounted above the route groups, lazy, resume + outbox; My messages; admin support inbox; E2E customer ↔ agent incl. a gateway restart) |
| S6     | Admin alerts: orders, payments, low stock                                | 7                                         | Backend ✅ (new order, payment received/failed, refund needed, low/out of stock → one notification per staff member by role, pushed live; admin emails for payments and stock on by default; Phase 7) ✅ UI (T7b): top-bar bell with unread badge, dropdown, mark all read, toasts for new orders and payments; per-user email preferences page |
| G1     | Cart                                                                     | 5                                         | ✅ Phase 5 (T5a backend; T5b: optimistic add, drawer, cart page with stock warnings, E2E) |
| G2     | Order lifecycle + history                                                | 5 (customer), 9 (admin)                   | ✅ Customer (Phase 5: T5a status machine + history; T5b My orders + timeline); admin (Phase 9: T9a transitions, history and audit; T9b order pages) |
| G3     | Reservation TTL                                                          | 5                                         | ✅ Phase 5 (T5a sweepers; T5b order page shows the payment window and EXPIRED state) |
| G4     | Async payment state machine                                              | 6                                         | ✅ Phase 6 T6a backend (PENDING/SUCCESSFUL/FAILED/EXPIRED, webhook + polling, one pending per order) + T6b screens |
| G5     | Late payments                                                            | 6                                         | ✅ Phase 6 T6a: late success re-takes copies via MarkOrderPaid, else Payment.needsRefund + admin alert log |
| G6     | RBAC roles (+ RIDER)                                                     | 1, 17                                     | ✅ Backend + admin UI (staff list, invite, role, activate); RIDER planned (17)|
| G7     | Media storage                                                            | 0 (S3 ready), 2 (uploads in admin)        | ✅ S3 configured, tested, public read live; `POST /admin/uploads/sign` ✅; admin drag-and-drop upload with progress and reorder ✅ (books, category tiles) |
| G8     | Bulk upload feedback loop                                                | 3                                         | ✅ Backend (template, dry run with per-row errors, job progress, error report via 5-min link) + admin wizard (category → template → upload → dry-run preview → import progress → summary + report; Phase 3) |
| G9     | Inventory ledger                                                         | 3                                         | ✅ Every stock change writes a `StockMovement` (adjust with reason + note, BULK_IMPORT, INITIAL); inventory page with movement history drawer ✅ (Phase 3) |
| G10    | Landmark + recipient phone                                               | 4                                         | ✅ Mandatory landmark, recipient name + `+237` phone separate from the payer (API and address form) |
| G11    | Shipping fallback                                                        | 4                                         | ✅ Most specific active rate wins (quarter → country); national default on the COUNTRY node cannot be removed |
| G12    | Bilingual                                                                | 0, 1 (then every phase)                   | ✅ FR/EN switcher saved on the profile (Phase 1); strings per phase |
| F01    | Bilingual FR/EN                                                          | 0, 1, all                                 | ✅ next-intl FR/EN, switcher + profile locale (Phase 1); strings per phase|
| F02    | Phone-first auth                                                         | 1                                         | ✅ Backend (phone or email login); phone-first sign-up and sign-in screens (T1b) |
| F03    | Persistent cart + merge                                                  | 5                                         | ✅ Phase 5 (T5a guest cookie cart + merge on sign-in; T5b screens, merge checked in E2E) |
| F04    | Order tracking timeline                                                  | 5                                         | ✅ Phase 5 (T5a timeline API; T5b order page timeline) |
| F05    | MoMo/OM auto-detect                                                      | 6                                         | ✅ T6a `guessChannel` + T6b operator selector pre-selected from the payer number (editable) |
| F06    | Payment waiting screen                                                   | 6 (push in 7)                             | ✅ T6b: approve on the phone + USSD code + countdown, resumed after a reload; ✅ T7b: pushed on `/me` (polling stays as fallback: 3 s while the socket is down, 15 s while up) |
| F07    | Address book                                                             | 4                                         | ✅ `/me/addresses` CRUD + set default (one default per user, ownership enforced); `/account/addresses` screen |
| F08    | Shipping rates + national default + ETA                                  | 4                                         | ✅ Rates with ETA range on any tier, national default, bulk set; `/admin/shipping` tree with own vs inherited fees |
| F09    | Admin order management + packing slip                                    | 9                                         | Backend ✅ (T9a: `GET /admin/orders` filters + cursor + tab counts, order detail with payments, `PATCH /admin/orders/:id/status` through `transition()` with history, event and audit; cancel returns stock and flags the refund); UI ✅ (T9b: `/admin/orders` tabs + search + date/region filters + cursor pages, `/admin/orders/[id]` with role-gated next step, cancel with a reason shown to the customer, printable packing slip) |
| F10    | Inventory ledger + thresholds                                            | 3                                         | Backend ✅ (AdjustStock with reasons, movement history, inventory list, low-stock → catalog outbox `stock.low`/`stock.out`, published in 7); inventory page ✅ (per-edition table, Low/Out views, inline restock, adjust dialog; Phase 3) |
| F11    | Bulk import (template, dry-run, report, upsert by SKU)                   | 3                                         | Backend ✅ (upsert by ISBN-13 in batches of 500, re-upload sets stock, dry run, error report); 5,000 rows: one manual run (T3a), automated tests use ≤ 7 rows; wizard ✅ (Phase 3) |
| F12    | RBAC                                                                     | 1                                         | ✅ Gateway `@Roles()`; admin menu and pages per role|
| F13    | Admin real-time notification centre                                      | 7                                         | Backend ✅ (notification-service, Socket.IO `/admin` + `/me` on the gateway, list/unread/mark-read REST, dedupe; toast within 2 s measured; Phase 7) ✅ UI (T7b): `/admin/notifications` centre (tabs per kind, unread + date filters, bulk mark read, cursor "Load more"); the E2E asserts the payment toast within 2 s |
| F14    | Chat linked to product/order, assignment, unread                         | 8                                         | Backend ✅ (T8a: context snapshot of a product or the customer's own order, assign/close with role rules and audit, unread counts per participant); UI ✅ (T8b: "Chat with us" on book and order pages, inbox views unassigned / mine / all with unread badges and thumbnails, assign to me / to an agent, close, context sidebar with recent orders) |
| F15    | Product variants                                                         | 2                                         | Backend ✅ (`catalog.ProductVariant` = edition, ISBN-13 SKU); storefront edition picker ✅; admin editions table ✅ (live ISBN-13 check, price override, partial PATCH) |
| F16    | Search (basic → typo tolerant)                                           | 2, 13                                     | Basic ✅ (tsvector + GIN, accent-insensitive prefix match, ISBN; storefront `/search` with filters); typo tolerance 13 |
| F17    | Customer notifications: email (EmailJS) now, SMS/WhatsApp later          | 7 (email channel), 11                     | Email channel ✅ for staff (EmailJS server-side, FR/EN per locale, send log + retries; Phase 7); customer emails 11; SMS provider pending |
| F18    | Promo codes                                                              | 12                                        | Planned                                                           |
| F19    | Free-shipping threshold per zone                                         | 12                                        | Planned                                                           |
| F20    | Admin dashboard KPIs                                                     | 9                                         | Backend ✅ (T9a: `GET /admin/dashboard` revenue/orders per store day, top books, regions, payment success rate, previous span; `GET /admin/todo`); UI ✅ (T9b: Home = To-do cards for every role, then ADMIN KPI tiles, revenue chart with table view, top books, low stock, recent orders) |
| F21    | Chat typing / offline → email (SMS later) / canned replies               | 8 / 11 / 13                               | Typing ✅ (T8a backend: Redis TTL, at most one event per 3 s; T8b UI: sent at most every 2 s, shown 4 s); offline → email Phase 11; canned replies Phase 13 |
| F22    | Back-in-stock alerts                                                     | 11                                        | Planned                                                           |
| F23    | Receipt / invoice PDF                                                    | 13                                        | Planned                                                           |
| F24    | Admin audit log                                                          | 1–4, 9 (writer from Phase 1, viewer in 9) | Writer ✅ (`auth.AuditLog`, same transaction); `catalog.AuditLog` ✅ (Phase 2); stock adjustments + imported books ✅ (Phase 3); `orders.AuditLog` ✅ (Phase 4: locations, rates); staff order status changes ✅ (Phase 9); viewer API ✅ (T9a: `GET /admin/audit` merges auth, catalog, orders, messaging); viewer UI ✅ (T9b: `/admin/audit`, actor/item/date filters, Load more; T10b: order rows show the order number) |
| F25    | Cash on delivery / pay on pickup                                         | 16                                        | Off by default; business decision pending                         |
| F26    | Pickup points                                                            | 16                                        | Planned                                                           |
| F27    | Reviews & ratings                                                        | 14                                        | Planned                                                           |
| F28    | Wishlist                                                                 | 14                                        | Planned                                                           |
| F29    | Refunds via Campay disbursement                                          | 16                                        | Demo payouts 10–25 XAF; live disbursement access to confirm       |
| F30    | Flash sales / scheduled prices                                           | 15                                        | Planned                                                           |
| F31    | PWA                                                                      | 15                                        | Planned                                                           |
| F32    | Delivery rider workflow                                                  | 17                                        | Planned                                                           |
| F33    | Admin customer list and customer details (added rev. 4)                  | 9                                         | Backend ✅ (T9a: `orders.CustomerStats` in the PAID transaction, `GET /admin/customers` All · Buyers · Never ordered, `GET /admin/customers/:id`); UI ✅ (T9b: `/admin/customers` tabs + search, `/admin/customers/[id]` stat cards, orders, addresses, conversations) |
| U1     | Low bandwidth / image pipeline / JS budget                               | 2 (images), 10 (budget), every phase      | 🟡 Images ✅ (next/image AVIF/WebP, responsive `sizes`, one preloaded LCP image); JS budget: every route 180–203 KB gz first load (T10b; a few routes 201–203 vs ~200); home HTML 767 KB. **Phase 10 criterion not met:** mobile Lighthouse performance 63 / 76 / 69 (home / book / category, T10b review, slow local CPU): re-measure in CI; owner ruling on partialPrefetching pending |
| U2     | XAF integer prices, FCFA formatting                                      | 0 (helper), 2, every phase                | Integer money in schema ✅; `formatXaf()` ✅; storefront prices (cards, edition picker, filters) ✅ |
| U3     | `+237` phone input                                                       | 1, 4                                      | ✅ Shared zod rule + `PhoneInput` (+237 prefix)|
| U4     | Fees visible before login; contact; order number everywhere              | 5, every phase                            | 🟡 Phase 5 ✅ (fee + total on the cart page before sign-in, CMD-xxxxx on order list/page); contact links: R1-final (frontend): footer `tel:` / WhatsApp / `mailto:` links, each shown once the owner supplies its value (`NEXT_PUBLIC_CONTACT_*`), plus "Chat with us" always |
| U5     | A screen for every payment state                                         | 6                                         | ✅ T6b: form, waiting, confirming, success (order PAID, next steps), failed (retry / switch operator), expired (restart), refund (contact) |
| D1–D10 | Blueprint defects                                                        | 0                                         | ✅ Done                                                           |
| R1     | Schema per service, no cross-schema relations                            | 0                                         | ✅ Done (migration applied)                                       |
| R2     | RabbitMQ + transactional outbox + idempotent consumers                   | 7 (+ events in 11, 16, 17)                | ✅ `ecommerce.events` topic exchange; outbox in catalog/orders/payments with relays (SKIP LOCKED lease, confirms); idempotent consumers with retry + dead-letter; bulk import on a durable queue (Phase 7) |
| R3     | Local JWT verification, rotating refresh tokens, httpOnly cookies        | 1                                         | ✅ (local HS256 verify, 15 min / 30 d rotated, family revoke, httpOnly cookies) |
| R4     | Oversell-proof reservations                                              | 5                                         | ✅ Phase 5 T5a: conditional reserve per line, all-or-nothing, race-tested |
| R5     | Campay webhook verification, re-query, polling, idempotency              | 6 (refunds 16)                            | ✅ Phase 6 T6a: HS256 signature, status re-query, polling with backoff, idempotent keys, demo amount + startup guard |
| R6     | Chat: one bidi stream per socket, Redis fan-out                          | 8                                         | ✅ (T8a): one Connect stream per /chat socket, Redis pub/sub across messaging replicas, Socket.IO Redis adapter on the gateway, client_message_id dedupe |
| R7     | Direct-to-S3 uploads, prefix layout, CloudFront in production            | 0 (✅ storage package, CORS), 2, 3, 10    | 🟡 AWS S3; public read live; admin presigned POST for `public/products` / `public/categories` ✅; `private/imports` presigned POST + `private/import-reports` 5-min GET ✅ (Phase 3); CloudFront + OAC (the Phase 10 part) is an owner step, runbook §5 |
| R8     | Health checks, logs, tracing                                             | 0 (health), 10                            | ✅ Health checks + `/api/health/ready` (process, database and RabbitMQ probed every 15 s since R1-final; not Redis); pino JSON logs + correlation id gateway → gRPC → outbox → consumers; OpenTelemetry (off unless `OTEL_EXPORTER_OTLP_ENDPOINT`); alerts documented in runbook §10 (T10a), set up by the owner |
| R9     | Neon region: dev us-east-1, prod Frankfurt                               | 0 (dev ✅), 10 (prod)                     | Dev done; prod steps in `docs/04-production-runbook.md` §1 (T10a); creating the project is the owner's launch step|
| X1     | Per-method `@GrpcMethod` while partially implemented                     | Conventions                               | ✅ Applied in product-service                                     |
| X2     | Migration safety (status check, reset branch on partial failure)         | 0, 10                                     | 🟡 CI `migrate status` + drift check (`migrate diff`, R1-final) on a Neon branch per run, database name from `NEON_DATABASE` (default `neondb`); the workflow has never run yet. Runbook ✅ (`docs/04-production-runbook.md` §8, T10a) |
| X3     | Prune Prisma CLI from images                                             | 10                                        | ✅ Prisma CLI/Studio/engines and build-only packages pruned; order-service 225 MB, gateway 216 MB uncompressed (were 775 MB); `migrator` target for migrations (T10a)|
| X4     | Explicit `sslmode=verify-full`                                           | 10                                        | ✅ Runtime URLs upgraded to `verify-full` (`withVerifiedTls`, T10a)|
| X5     | `neon init` writes global AI-tool configs                                | —                                         | Informational                                                     |
| X6     | EmailJS server-side access (enable, private key, template)               | 0 (you), 7                                | ✅ Non-browser access + private key verified; template maps `{{to_email}}`/`{{subject}}`/`{{{message}}}`; real send rendered correctly (owner confirmed 2026-12-17) |
| X7     | Local AWS `default` profile session expires                              | 10 (production IAM)                       | Informational until Phase 10                                      |
| X8     | Public read for `public/*`                                               | 0 (you) / 2, 10 (CloudFront)              | ✅ Bucket policy applied (public/* only); CloudFront: owner step (runbook §5) |
| X9     | Rotate demo credentials shared in chat; live keys only in secret storage | 10                                        | Runbook ✅ (§4, §6, T10a); the rotation itself is the owner's launch step|

## 8. Open decisions (needed before the phase noted)

| Decision                                                                                   | Needed by         | Recommendation                                                                                                       |
| ------------------------------------------------------------------------------------------ | ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Public read for `public/*` images: bucket policy now, or CloudFront + OAC now (X8)         | Phase 2           | Bucket policy now (one statement, `public/*` only); CloudFront in Phase 10                                           |
| EmailJS server-side access: enable non-browser API, provide private key + template ID (X6) | Phase 7           | One generic template; check the plan's monthly email quota against expected order volume                             |
| Production hosting target                                                                  | Phase 10          | Single VM + compose to start, same region as Neon                                                                    |
| SMS/WhatsApp provider (email covers notifications until then)                              | Phase 11 or later | Compare local SMS aggregators with the WhatsApp Business API on price per message and delivery to MTN/Orange numbers |
| Enable cash on delivery, and in which zones                                                | Phase 16          | Start with one city where you control delivery                                                                       |
| Campay disbursement access for refunds                                                     | Phase 16          | Request it from Campay early; it may need extra account verification                                                 |
| Proof of delivery: code only, or code + photo                                              | Phase 17          | Code only first; photo when disputes appear                                                                          |

**Decided:** variants are built in Phase 2 (all features are in scope); Neon dev project is in us-east-1, production goes to Frankfurt in Phase 10; reservation and payment window = 15 minutes; **file storage = your AWS S3 bucket** (rev. 3); **email via EmailJS** for notifications until an SMS provider is chosen (rev. 3); Campay demo payments charge a 25 XAF test amount (rev. 3); **the store sells books** (product = book, variant = edition with its ISBN-13) and the **frontend design system in §11** is binding (rev. 4).

## 9. Frontend route map (target, before designs)

```
(shop)        /  /c/[slug]  /p/[slug]  /search  /sales  /cart  /checkout  /checkout/pay/[paymentId]
(auth)        /sign-in  /sign-up
(account)     /account  /account/orders  /account/orders/[id]  /account/orders/[id]/receipt
              /account/addresses  /account/messages  /account/wishlist  /account/notifications
admin         /admin (dashboard)  /admin/orders  /admin/orders/[id]  /admin/customers  /admin/customers/[id]
              /admin/products  /admin/products/new
              /admin/products/[id]  /admin/categories  /admin/inventory  /admin/imports  /admin/shipping
              /admin/pickup-points  /admin/promotions  /admin/sales  /admin/reviews  /admin/support
              /admin/canned-replies  /admin/notifications  /admin/messages-log  /admin/deliveries
              /admin/staff  /admin/audit
rider         /rider  /rider/deliveries/[id]
```

## 10. REST surface exposed by the gateway (target)

| Area              | Public                                                                   | Customer                                                                       | Staff / Rider                                                                                                          |
| ----------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Auth              | `POST /auth/register`, `/login`, `/refresh`, `/logout`                   | `GET /auth/me`, `PATCH /me` (locale)                                           | `GET/POST /admin/staff`, `PATCH /admin/staff/:id`                                                                      |
| Catalog           | `GET /categories`, `/products`, `/products/:slug`, `/search/suggest`     |                                                                                | `POST/PATCH /admin/categories`, `/admin/products`, `POST /admin/uploads/sign`                                          |
| Inventory         |                                                                          | `POST /stock-subscriptions`                                                    | `POST /admin/variants/:id/stock`, `GET /admin/variants/:id/movements`, `POST /admin/imports`, `GET /admin/imports/:id` |
| Shipping          | `GET /locations?parentId=`, `POST /shipping/quote`, `GET /pickup-points` | `/me/addresses` CRUD                                                           | `PUT /admin/shipping-rates`, `/admin/locations`, `/admin/pickup-points`                                                |
| Cart & orders     | `GET/PUT /cart` (guest cookie)                                           | `POST /checkout`, `GET /me/orders`, `/me/orders/:id`, `/me/orders/:id/receipt` | `GET /admin/orders`, `PATCH /admin/orders/:id/status`                                                                  |
| Promotions        |                                                                          | `POST /cart/promo`                                                             | `/admin/promotions` CRUD                                                                                               |
| Payments          | `GET /webhooks/campay` (Campay only)                                     | `POST /payments`, `GET /payments/:id`                                          | `POST /admin/orders/:id/refunds`, `POST /admin/orders/:id/cash-collected`                                              |
| Engagement        | `GET /products/:slug/reviews`                                            | `POST /reviews`, `/me/wishlist` CRUD, `/me/notification-preferences`           | `/admin/reviews` (moderate), `/admin/price-schedules` CRUD                                                             |
| Notifications     |                                                                          |                                                                                | `GET /admin/notifications`, `POST /admin/notifications/read`, `GET /admin/messages-log`                                |
| Chat              |                                                                          | WS `/chat`                                                                     | WS `/chat`, `GET /admin/conversations`, `/admin/canned-replies` CRUD                                                   |
| Deliveries        |                                                                          |                                                                                | `POST /admin/deliveries` (assign), `GET /rider/deliveries`, `PATCH /rider/deliveries/:id`                              |
| Dashboard & audit |                                                                          |                                                                                | `GET /admin/dashboard`, `GET /admin/audit`, `GET /admin/customers`, `GET /admin/customers/:id`                                                                           |
| Realtime          |                                                                          | WS `/me`                                                                       | WS `/admin`                                                                                                            |

---

## 11. Frontend design system & UI decisions (binding)

Decided 2026-11-12. Applies to every storefront, account and admin screen. Change this section first if a screen needs to differ.

### 11.1 References and what we take from each

| Reference                                                                                                                                                           | Used for                                                                                         | Take                                                                                                                                     | Never take                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Wonder theme, "Interior" demo** — <https://wonder-theme-interior.myshopify.com/>                                                                                  | Storefront layout: header, home sections, product cards, category and product pages, cart drawer | Section order, grid, spacing, card anatomy, interactions (rebuilt by us in React)                                                        | Its code, images, text, "NOOK" name or logo. Wonder is a paid Shopify theme: we copy the **layout**, not the assets |
| **Shopify "Start an online store" page** (PDF provided 2026-11-12)                                                                                                  | Visual style of the home page and the footer                                                     | Large light headlines, light-grey and black rounded panels, black pill buttons, dark FAQ accordion, email sign-up band, black footer bar | Shopify's logo, wording, statistics or the brand-logo strip                                                         |
| **Shopify admin / Polaris patterns** — <https://polaris.shopify.com/patterns/resource-index-layout>, <https://polaris.shopify.com/patterns/resource-details-layout> | Admin dashboard                                                                                  | Page shapes (index, details, settings, home), sidebar, save bar, badges                                                                  | Polaris components themselves: we build with shadcn/ui                                                              |

Mobbin (<https://mobbin.com>) needs a paid login; search "Shopify" (web) there to see the real admin screens. The rules below already follow them.

**Before building a storefront page**, open the matching page of the Wonder demo (home, a collection, a product, the cart drawer) and match its layout at 1440 px and 390 px widths.

### 11.2 Colour tokens

Defined once as CSS variables in `globals.css` and mapped to the Tailwind/shadcn theme. No hex values in components.

| Token                                             | Hex                                           | Use                                                                                          |
| ------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `--brand-500`                                     | `#ED7014`                                     | Main call to action (Add to cart, Checkout, Pay, Save), active tab or menu indicator, badges |
| `--brand-600`                                     | `#D16002`                                     | Hover and pressed states of brand elements, focus ring                                       |
| `--brand-700`                                     | `#A84D02`                                     | Orange **text and links on white**, sale price (5.6:1)                                       |
| `--black`                                         | `#0A0A0A`                                     | Text, secondary pill buttons, dark panels, footer, announcement bar                          |
| `--white`                                         | `#FFFFFF`                                     | Page background, cards                                                                       |
| `--neutral-50`                                    | `#F5F5F3`                                     | Light panels (Shopify-style grey sections), image tiles behind book covers                   |
| `--neutral-200`                                   | `#E5E5E5`                                     | Borders, dividers                                                                            |
| `--neutral-500`                                   | `#6B6B6B`                                     | Secondary text (5.3:1 on white, 4.9:1 on `--neutral-50`)                                     |
| `--success` / `--warning` / `--danger` / `--info` | `#166534` / `#92400E` / `#B91C1C` / `#1D4ED8` | Status only, never decoration; AA as text on their own 10 % tint (badges)                    |

Contrast rules (WCAG AA):

- `#ED7014` and `#D16002` are **too light for normal text on white** (3.0:1 and 3.9:1). Use them for shapes, icons, large headings (≥ 24 px) and button backgrounds only.
- Text on an orange button is **black** (6.9:1). A button that needs white text uses `--brand-700`.
- One orange primary button per view. Secondary actions are black pills; tertiary are underlined text links (Wonder style).
- Sale: discounted price in `--brand-700`, old price struck through in `--neutral-500`, "-15 %" badge black with white text.
- axe (WCAG 2.1 A/AA) checks the main storefront, account, checkout and admin pages in `apps/web-frontend/e2e/a11y.e2e.ts` (CI e2e job); a new colour pairing must pass it.

### 11.3 Typography, shape and spacing

- Font: **Inter** (variable, via `next/font`, latin + latin-ext for French accents). Headings weight 400 with letter-spacing −0.02em (the light, large Shopify look); body 400; labels and buttons 500.
- Sizes (desktop / mobile): hero 64 / 40 px · section title 40 / 28 · card title 16 / 15 · body 16 · small labels 12 (uppercase, +0.08em tracking, used for author names on cards).
- Radius: pills (buttons, search, chips, email inputs) fully rounded; panels and banners 24 px; cards and image tiles 12 px; admin cards 12 px; inputs 10 px.
- Layout: 1440 px max width with 32 px gutters on desktop, 16 px on mobile; section spacing 96 px desktop / 56 px mobile.
- Icons: one outline set (lucide), 1.5 px stroke, 24 px in the header, 20 px elsewhere.
- Motion: 150–250 ms ease-out; carousels swipe on touch; respect `prefers-reduced-motion`. No parallax (performance budget U1).

### 11.4 Storefront home page and global chrome (hybrid: Wonder layout + Shopify style)

Global chrome on every shop page:

- **Announcement bar** (black, white 13 px text): left "Need help? FAQ →", centre a rotating message ("Pay with MTN MoMo or Orange Money", "Delivery across all 10 regions"), right "Contact us →".
- **Header** (Wonder): logo left; wide pill search centre ("Title, author or ISBN…", live suggestions from Phase 13); right: FR/EN switcher (replaces Wonder's currency picker), account icon, cart icon with count. Second row: centred category menu with mega-menus (top-level categories from §11.8, "Deals" link in `--brand-700`). The row needs 1280 px: below that it is replaced by the menu button (drawer), and "All categories" shows in the row from 1440 px. From the keyboard a mega-menu opens with a disclosure button after each top link (visible on focus), so Tab does not walk every sub-category. On scroll the header becomes one compact sticky row (menu button, logo, search, icons).
- **Cart**: slide-in drawer from the right (Wonder), with a free-delivery progress bar once Phase 12 exists.
- **Footer** (hybrid): black panel. Top: 4 columns — Popular categories · Customer service (FAQ, Contact: "Chat with us" always, plus phone `tel:`, WhatsApp `wa.me` and e-mail `mailto:` links when the owner sets `NEXT_PUBLIC_CONTACT_*` (U4), Track my order, Returns; the announcement bar's "Contact us →" lands on this column) · Information (About, Terms, Privacy, Delivery; an item whose page does not exist yet is muted plain text, never styled as a link) · Newsletter (text + pill email input with orange button + consent checkbox). Bottom bar (Shopify style): logo · FR/EN switcher · payment logos (MTN MoMo, Orange Money) · social icons · legal links. Round back-to-top button bottom-right.

Home page sections, in this order. "Wonder" and "Shopify" name the section being copied.

| #   | Section                 | From                                         | Bookstore content                                                                                                                                                                   | Release        |
| --- | ----------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | Hero slideshow          | Wonder slideshow                             | 3 slides, full-width image (two-photo split on desktop), eyebrow label, 64 px headline, underlined link CTA, dots below. E.g. "New this season", "Back to school", "African voices" | R1             |
| 2   | Shop by category        | Wonder "Shop by Department"                  | Centred title, row of 6–8 category tiles (book-stack photo cut out on white + label), scrolls sideways on mobile                                                                    | R1             |
| 3   | Collage                 | Wonder collage                               | One large banner left + two stacked right, headline + underlined link each (e.g. Novels, Children, School)                                                                          | R1             |
| 4   | Title + tabbed carousel | Wonder rich text + featured collections tabs | Tabs "New arrivals / Best sellers / Staff picks", 4 cards visible on desktop, 2 on mobile, progress bar under the carousel                                                          | R1             |
| 5   | "Why buy from us"       | Shopify black panel with 3 cards             | Black rounded panel, light headline, 3 dark cards with an illustration each: Pay by Mobile Money · Delivery to every region · Live chat support. Optional quote below               | R1             |
| 6   | Sale banner             | Wonder image-with-text "Sale"                | Photo left, black text panel right (Wonder uses maroon; we use black with an orange CTA)                                                                                            | R1             |
| 7   | Second tabbed carousel  | Wonder                                       | Tabs "School / Children / Business"                                                                                                                                                 | R1             |
| 8   | Book of the month       | Wonder blur banner                           | Large cover + 3 highlight callouts + "Discover" CTA                                                                                                                                 | R1             |
| 9   | Numbers                 | Shopify stats cards                          | Two grey rounded cards, e.g. "4 000+ titles", "10 regions delivered". **Real numbers from the database only**; hidden until they are meaningful                                     | R1             |
| 10  | Shop the shelf          | Wonder shoppable image                       | Bookshelf photo with hotspots linking to books                                                                                                                                      | R2             |
| 11  | Collections grid        | Wonder grid view + multicolumn               | 4 tiles: Cameroonian authors, Literary fiction ("Literary prizes" once books carry prize data), Classics, Self-improvement                                                                                                           | R1             |
| 12  | Help grid               | Shopify "Build with help by your side"       | 4 icons + title + one line: Chat support · Mobile Money · Tracked delivery · Easy returns                                                                                           | R1             |
| 13  | Quick links             | Wonder pills navigation                      | Pills: New arrivals, Best sellers, Deals, Under 5 000 FCFA, School year 2026–2027                                                                                                   | R1             |
| 14  | Testimonials marquee    | Wonder                                       | **Real verified reviews only** (Phase 14); hidden before                                                                                                                            | R3             |
| 15  | Publisher logos         | Wonder brands / Shopify logo strip           | Only publishers we actually stock and have permission to show                                                                                                                       | When available |
| 16  | FAQ                     | Shopify dark accordion                       | Black rounded panel, 6 questions (delivery times and fees, payment, returns, order tracking, school lists, contact)                                                                 | R1             |
| 17  | Email sign-up band      | Shopify "Your ideas. Our platform."          | Grey band, light headline "Join thousands of readers", pill email input with black button, consent line                                                                             | R1             |

Wonder sections deliberately left out: TikTok video reels (no video content yet), the parallax "10,000 inspirations" (performance), the city grid (no equivalent).

### 11.5 Storefront pages

- **Product card** (Wonder anatomy): cover on a `--neutral-50` tile, 3:4 ratio, cover centred with a soft shadow (uniform grid whatever the cover size); badges top-left ("New", "-15 %", "Last copies"); author in small uppercase grey; title (2 lines max); price (sale price in `--brand-700` + struck-through old price); Wonder's colour dots become small edition chips ("FR · Paperback"). Quick "Add to cart" appears on hover (desktop) or as an icon button (mobile).
- **Category page**: title and short description banner; left filter sidebar (drawer on mobile): sub-category, author, language, format, price range, availability; sort dropdown (relevance, newest, price, best sellers); grid 4 columns desktop / 2 mobile; "Load more" plus page numbers for SEO.
- **Product page**: gallery left (front cover, back cover, sample pages; zoom); right: author link, title, subtitle, price, **edition picker** (format chips + language chips; disabled when out of stock), quantity, **Add to cart** (orange) + **Buy now** (black pill), stock badge, delivery estimate for the saved or chosen city, "Chat with us" link; accordions: Description · Details (ISBN-13, publisher, year, pages, language, format) · Delivery & returns. Below: "More by this author", "You may also like".
- **Cart, checkout, account and payment screens**: same tokens; checkout uses a focused layout (logo only, no menu), as Shopify does.
- **Live chat** (Phase 8): "Chat with us" opens a non-modal panel (380 px, bottom-right; nearly full screen on phones) above a round black launcher with an orange unread badge; it stays open across pages. Our messages in black bubbles, the bookshop's in `--neutral-50`; the back-to-top button sits above the launcher.
- **Loading placeholders** (storefront, account and admin): grey `--neutral-50` blocks in the shape of the content that is coming (cards, rows, a title bar), no spinners for page content, inside one `role="status"` element labelled "Loading…" (`aria-label`). In the admin, whose page is `--neutral-50`, placeholders are white cards holding the grey blocks, and title bars are `--neutral-200`. A list loaded in the browser shows grey 48 px rows in its card (one shared rows placeholder). Every page folder whose page reads the request (params, search params, the session, per-user data) has its own `loading.tsx`. A failed load shows what failed and a **Retry** button in place of the content (`role="alert"`), never an empty page.

### 11.6 Admin dashboard (Shopify admin pattern)

Goal: **a new employee can manage orders and add books without being taught.** Every rule below serves that.

Shell:

- **Left sidebar** (white, 240 px, collapsible on tablet, drawer on mobile), plain words, icon + label, filtered by role: Home · Orders (badge = orders to process) · Customers · Books (All books, Categories, Inventory, Import) · Shipping · Messages (badge = unassigned chats) · Promotions (R2) · Notifications · Settings (Staff, Audit log). Active item: `--neutral-50` background + 3 px orange bar.
- **Top bar**: global search (order number, customer phone, book title, ISBN) with the `/` shortcut, notification bell, user menu (language, sign out).

Only four page shapes exist. Every admin page is one of them:

1. **Home**: greeting + date range; **"To do" cards first**, each a count linking to a pre-filtered list ("5 orders to ship", "2 payments pending", "3 books low in stock", "1 unassigned chat"); then KPI tiles (revenue, orders, average basket, payment success rate) with change vs. the previous period; revenue chart; top books; recent orders; low-stock list.
2. **Index (list)**: page title + **one primary action** top-right ("Add book"); tabs = saved views with counts (Orders: All · Unpaid · To ship · Shipped · Delivered · Cancelled); search + filter chips; table with checkboxes and bulk actions where a bulk action exists (Orders: the next status for every selected order; Customers has none, so no checkboxes); clicking a row opens its details page; 50 rows per page; **empty state** = illustration, one sentence, one button.
3. **Details (create / edit)**: back arrow + title + status badges; **two columns**: main column (cards: Book info, Editions, Images / Order items, Payment, Timeline) and side column (Status, Category, Organisation / Customer, Address, Notes); **sticky "Unsaved changes" bar** with Discard and Save as soon as anything changes; destructive actions at the bottom, behind a confirmation that states the consequence ("Cancel order #1042? Stock is returned and the customer is notified.").
4. **Settings**: left column with the section title + a one-line explanation, right column with the form card.

One exception (Phase 8): **Messages** (support inbox) shows an index list (view tabs Unassigned · Mine · All, unread badges) and a conversation side by side, with the details side column (the book or order, the customer's latest orders) on wide screens, because an agent needs the list and the conversation at once. Below `lg` it falls back to list, then conversation.

Shared rules:

- **Status badges** never change meaning. Payment: Paid (green), Pending (amber), Failed (red), Refunded (grey). Fulfilment: Unfulfilled (amber), Shipped (blue), Delivered (green), Cancelled (grey). Stock: In stock (green), Low (amber), Out (red).
- Buttons say what they do ("Mark as shipped", "Add edition", "Save book"), never "Submit" or "OK".
- Category pickers (book form, book list filter, import) list each shelf followed by its sub-categories, written "Shelf › Sub-category", so the choice is clear when the list is closed and to screen readers.
- Every form field has a label and, when the meaning is not obvious, one line of help text under it (e.g. "Low-stock alert: you get a notification when available copies fall to this number").
- On an order, the next valid status is the primary button; other actions sit in a "More actions" menu.
- **Setup guide** on Home until complete: add your first book · set delivery fees · make a test payment · invite a colleague.
- Density: 14 px base text, 48 px table rows, 12 px card radius, white cards on a `--neutral-50` page background. Orange only for the one primary action and the active menu bar.
- Toasts confirm every save ("Book saved"); errors appear next to the field, never only in a toast.
- Charts: single series in `--brand-500`, neutral grid. While the admin routes are over the U1 JS budget, Home's revenue chart is a server-rendered CSS bar chart (0 KB of JS, with a "Show as a table" fallback); shadcn charts (Recharts) once the budget allows.
- Works on a tablet; Orders and Inventory are usable on a phone.

**New-employee test** (Phase 9 exit): a staff member who has never seen the admin, without help, (1) finds an order by the customer's phone and marks it shipped, (2) adds a book with two editions and a cover, (3) restocks a book, each in under 5 minutes. Fix whatever they get stuck on.

### 11.7 Content language

FR is the default, EN the second language (F01). Every string comes from the message files. Examples in this section are in English; the real copy is written in both languages.

### 11.8 Book catalogue model and category tree

- **Product = book (the work)**: title, subtitle, authors, publisher, year, pages, description, category, images.
- **Variant = edition**: format (Paperback, Hardcover, Pocket) × language (FR, EN…), each with its own **ISBN-13 (used as SKU)**, price, stock and low-stock threshold.
- eBooks and audiobooks are out of scope (no digital delivery).

Category tree: two levels, based on the BISAC industry standard (<https://www.bisg.org/complete-bisac-subject-headings-list>) and adapted to Cameroon's bilingual market. The header mega-menu shows the first 8; "All categories" lists everything.

| Top level (FR / EN)                        | Sub-categories                                                                                                                                 | BISAC prefixes (import mapping)   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Romans & Fiction / Fiction                 | Literary fiction, Romance, Thriller & suspense, Mystery & crime, Fantasy, Science fiction, Horror, Historical fiction, Short stories, Classics | FIC                               |
| Littérature africaine / African literature | Cameroonian authors, African novels (francophone), African novels (anglophone), Poetry, Theatre                                                | FIC, POE, DRA (+ African subject) |
| Jeunesse / Children & teens                | Picture books 0–5, Early readers 6–8, Middle grade 9–12, Young adult, Activity & colouring                                                     | JUV, JNF, YAF, YAN                |
| Scolaire / School books                    | Nursery, Primary, Secondary (francophone), Secondary (anglophone), Exam prep (BEPC, Probatoire, Bac, GCE O/A Level)                            | EDU, STU, JNF                     |
| Université & Pro / Higher education        | Law, Medicine & health, Engineering, Economics & management, Computer science                                                                  | LAW, MED, TEC, BUS, COM           |
| BD, Manga & Comics                         | Bandes dessinées, Manga, Comics, Graphic novels                                                                                                | CGN                               |
| Business & Économie / Business             | Entrepreneurship, Management, Finance & investing, Marketing                                                                                   | BUS                               |
| Développement personnel / Self-help        | Personal growth, Productivity, Psychology, Relationships                                                                                       | SEL, PSY                          |
| Religion & Spiritualité / Religion         | Christianity (Bibles, devotionals), Islam, Spirituality                                                                                        | REL, BIB                          |
| Biographies & Mémoires / Biographies       | Leaders & politics, Sport & culture, Memoirs                                                                                                   | BIO                               |
| Histoire & Société / History & society     | African history, World history, Politics, Philosophy                                                                                           | HIS, POL, PHI, SOC                |
| Sciences & Tech                            | Popular science, Programming, Nature & environment                                                                                             | SCI, COM, NAT                     |
| Cuisine & Bien-être / Food & wellbeing     | African cooking, World cooking, Health & fitness, Parenting                                                                                    | CKB, HEA, FAM                     |
| Arts, Loisirs & Voyages / Arts & leisure   | Art & photography, Music, Travel, Sports                                                                                                       | ART, PHO, MUS, TRV, SPO           |
| Langues & Dictionnaires / Languages        | French, English, Other languages, Dictionaries                                                                                                 | LAN, FOR, REF                     |

### 11.9 Images and demo data: allowed sources

| Source                                                                                                                                | Use                                                                                                      | Rules                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Open Library** — Search API <https://openlibrary.org/dev/docs/api/search>, Covers API <https://openlibrary.org/dev/docs/api/covers> | Book metadata (title, authors, publisher, year, pages, subjects, ISBN) and covers for the demo catalogue | The seed script runs once at about 1 request per second with a descriptive User-Agent; covers are **downloaded once and stored in our S3** (`public/products/`), never hot-linked; credit "Book data and covers: Open Library" in the footer or About page |
| **Google Books API**                                                                                                                  | Fallback for descriptions and covers that Open Library lacks                                             | API key in `.env`; same copy-to-S3 rule                                                                                                                                                                                                                    |
| **Unsplash** (<https://unsplash.com/license>) or Pexels                                                                               | Hero, banners, category tiles, "Why buy from us" photos (reading, bookshelves, students, libraries)      | Free under their licences; store the photographer credit with each image                                                                                                                                                                                   |
| Our own photos / publishers' press kits                                                                                               | Production images                                                                                        | Preferred for launch                                                                                                                                                                                                                                       |
| **Pinterest — not allowed**                                                                                                           | —                                                                                                        | Pins belong to their uploaders and are not licensed for reuse; Pinterest's terms forbid scraping                                                                                                                                                           |
| **Wonder demo / Shopify pages — not allowed as assets**                                                                               | —                                                                                                        | Layout reference only (§11.1)                                                                                                                                                                                                                              |

Demo data rules: prices generated in realistic FCFA ranges per category; stock random, with some books low or out of stock to exercise the badges and alerts; every seeded row tagged so it can be deleted before launch.
