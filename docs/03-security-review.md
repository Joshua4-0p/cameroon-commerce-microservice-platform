# Security review — Release 1 (Phase 10, T10a)

Scope: the repo as of branch `release-1` (gateway, six gRPC services, shared packages, Dockerfiles, CI). Method: read the
code paths per area below, check each against the plan's requirements (R3, R5, R7, F12, G6), fix what lives in the repo,
and list what needs an owner decision. Production infrastructure does not exist yet; its controls are in the runbook
(`docs/04-production-runbook.md`).

Severity: **H** high, **M** medium, **L** low. Status: **Fixed** (commit in T10a), **OK** (already right, checked),
**Accepted** (known, kept on purpose), **Owner** (needs an owner action or decision).

## Summary

| # | Area | Finding | Sev | Status |
|---|------|---------|-----|--------|
| 1 | Dependencies | `pnpm audit`: 1 critical + 7 high (engine.io, ws, cross-spawn, effect, minimatch) | H | Fixed: overrides in `pnpm-workspace.yaml`; 0 high/critical left (2 moderate in eslint's minimatch 10, dev only) |
| 2 | Internal gRPC | Services listened on `0.0.0.0` with no transport auth; they trust the `userId`/`role` the gateway sends | H | Fixed: `GRPC_BIND_HOST` (default `127.0.0.1`); compose sets `0.0.0.0` on a private network with no published port. mTLS optional, documented (§2) |
| 3 | Rate limits | Payment initiate unlimited (each call sends a USSD prompt to a phone) | M | Fixed: 6 per user per 5 min, 429 |
| 4 | Rate limits | Chat `start` shared the send limit (an inbox flood); `typing`/`read` unlimited; no cap on `/chat` sockets per user (each holds a gRPC stream) | M | Fixed: start 3/min, read + typing 60/10 s, 10 sockets per user per gateway instance (slot released once, on disconnect or connection close; none taken by a socket whose connection closed during the auth check) |
| 5 | Rate limits | Unauthenticated engine.io connections not limited (T7a m4) | M | Fixed: per-IP handshake limit (`WS_HANDSHAKES_PER_MINUTE`, default 120), the IP resolved like Express's `req.ip` (`proxy-addr` + the app's compiled trust setting: a spoofed X-Forwarded-For hop is ignored); 64 KB max message |
| 6 | Rate limits / logs | Behind a proxy every client has the proxy's IP (the auth throttle becomes one bucket for everyone) | M | Fixed: `TRUST_PROXY` (hop count) sets Express "trust proxy"; unset = no forwarded header trusted |
| 7 | Secrets | The gateway accepted any `JWT_ACCESS_SECRET` length in production; the `.env.example` placeholder was accepted everywhere | M | Fixed: production refuses < 32 chars or the `change-me` placeholder (gateway and auth-service) |
| 8 | Database TLS | `sslmode=require` (node-postgres verifies today, libpq semantics do not, and pg plans to align) | L | Fixed (X4): runtime URLs are upgraded to `sslmode=verify-full` (`withVerifiedTls`) |
| 9 | Logs | An access log could record the Campay webhook signature (it travels in the query string) | L | Fixed by design: the access log writes the path only |
| 10 | Authorization | Staff role read from the access token: a demoted or deactivated ADMIN keeps the role up to one access TTL (15 min) (T9a m5) | L | Accepted: TTL is 15 min and refresh re-reads the user. Owner may ask for a DB re-check on destructive admin actions |
| 11 | Webhook | Forged Campay callbacks | — | OK (R5): HS256 signature, timing-safe compare, `alg` pinned, expiry checked; the status is re-queried from Campay, never taken from the query; a replay = one more status query. Never rate-limited (Campay sends once) |
| 12 | IDOR | Orders, addresses, payments, chats | — | OK: see §1 |
| 13 | Uploads | Presigned POST | — | OK: staff roles only, server-chosen key (`<folder>/<year>/<uuid>.<ext>`), content-type allow-list (no SVG), `content-length-range` per folder (2–20 MB), 5-min expiry; book/category image URLs must start with `S3_PUBLIC_BASE_URL/<folder>/`. Storage/credential failures now answer 503 `STORAGE_UNAVAILABLE` instead of a bare 500 |
| 14 | Auth | Passwords, sessions, CSRF | — | OK (R3): argon2id; access JWT HS256 15 min verified locally; opaque refresh tokens stored hashed, rotated with reuse detection (family revoke); httpOnly + SameSite=Lax cookies, `Secure` over HTTPS; non-GET needs the `X-CSRF` header; WebSocket Origin checked |
| 15 | Errors | Internal details | — | OK: 500 bodies are generic; UNAVAILABLE / DEADLINE_EXCEEDED texts are fixed (grpc-js text names hosts and ports) |
| 16 | Headers | — | — | OK: helmet defaults; CORS restricted to `CORS_ORIGIN` with credentials |
| 17 | Availability | A hung service held a gateway request (and the admin screen) for minutes | M | Fixed: default deadline on every unary gRPC call (`GRPC_DEADLINE_MS`, 15 s) → 504; streams excluded |
| 18 | Dead letters | Stock return / paid event silently stuck after the retries (T9a m7, T7a m1) | M | Fixed: every dead letter logs `alert: "dead_letter"` at error level (alert rule in the runbook); paid-event re-sends back off to daily with an ADMIN ALERT |
| 19 | Secrets in repo | — | — | OK: `.env` ignored (also by `.dockerignore`); CI masks the Neon password; no secret committed |
| 20 | Campay demo credentials shared in chat (X9) | — | M | Owner: rotate them (runbook §7) |
| 21 | Deployment secrets | `docker-compose.prod.yml` gave `env_file: .env.production` to every container: web-frontend (internet-facing, on both networks) held the database URL, the JWT key, Campay, EmailJS and AWS keys; any RCE in one service exposed every secret. Redis had no password; RabbitMQ credentials only by convention | M | Fixed: no `env_file`; `.env.production` feeds Compose substitution only and each service lists the variables it needs (map in runbook §6): web-frontend gets no secret and sits on the edge network only (it cannot reach Postgres, Redis, RabbitMQ or gRPC); the gateway gets no database URL; Campay keys only in payment-service, EmailJS only in notification-service, AWS only in the gateway and product-service. Redis runs with `requirepass` (`REDIS_URL` carries it); RabbitMQ creates `RABBITMQ_USER` with a required password, never guest/guest. Remaining: one Neon role for all six services (owner item below) |

## 1. Authorization (IDOR)

Identity always comes from the verified access cookie; the gateway never takes a user id from the body, query or path
on customer routes. Services re-check ownership in their own query, so another user's id is a 404 (no existence leak):

- **Orders**: `GET /me/orders/:id` → `getOrder({ id, userId })`; checkout's `addressId` is looked up by `(id, userId)`.
- **Addresses**: every read and write is `findFirst({ id, userId })` (`apps/order-service/src/addresses.ts`).
- **Payments**: initiate reads the order with the caller's `userId` (another user's order is NOT_FOUND); status reads
  filter by `userId`; the customer view drops the Campay reference and the user id.
- **Chats**: the gateway stamps `userId`/`role` from the token on every stream event; messaging-service checks the
  conversation's `customerId` for customers and the chat-staff roles for agents; an order context must belong to the
  customer.
- **Admin**: `@Roles()` per controller/route (F12); customer personal data only for ADMIN and SUPPORT_AGENT (F33).

## 2. Internal network and optional mTLS

The services authenticate nobody: whoever reaches a gRPC port can act as any user. The control is the network:

- `GRPC_BIND_HOST` defaults to `127.0.0.1` (dev: one machine). On a private container network set `0.0.0.0` and never
  publish 5001–5006 (`docker-compose.prod.yml` does exactly this). Only the gateway (8080) sits behind the HTTPS proxy.
- On a network spanning several hosts, add mTLS. grpc-js supports it without new dependencies: services use
  `ServerCredentials.createSsl(caCert, [{ private_key, cert_chain }], true)` (client certificate required), clients
  `credentials.createSsl(caCert, clientKey, clientCert)`, passed through Nest's `credentials` option in
  `startGrpcService` and `grpcClient()` (and the gateway's `GrpcClientsModule`). A private CA (one `openssl` root or
  `step-ca`) issues one certificate per service. Not built: a single VM does not need it.

## 3. Rate limits (Redis-backed, shared by gateway replicas, unless noted)

| What | Limit | Key |
|------|-------|-----|
| `/auth/*` (login, register, refresh...) | 20 / min per route | client IP (the real one with `TRUST_PROXY`) |
| `POST /me/orders/:id/payments` | 6 / 5 min | user |
| Chat send | 20 / 10 s | user |
| Chat start | 3 / min | user |
| Chat read + typing | 60 / 10 s | user (typing over it is dropped) |
| `/chat` sockets | 10 per user | per gateway instance (memory) |
| Socket.IO handshakes | 120 / min | client IP, per gateway instance (memory) |
| Campay webhook | none, on purpose | — |

Not limited: catalogue reads (public, cached by Next, cheap). Put a per-IP limit at the proxy/WAF if abuse shows.

## 4. Secret management

- Every secret comes from env: `.env` locally (never committed), the production secret store or a root-only
  `.env.production` on the VM in production. List and rotation steps: runbook §6.
- To rotate before launch: the Campay demo credentials shared in chat (X9), and any AWS access key used on a laptop
  (production uses a role or a dedicated least-privilege IAM user, runbook §5).
- Rotating `JWT_ACCESS_SECRET` signs nobody out for long: access tokens fail, the client refreshes (refresh tokens are
  opaque, not signed with it).

## 5. Dependency audit

`pnpm audit` after the overrides: 0 critical, 0 high, 2 moderate (minimatch 10 under eslint: ReDoS in dev tooling; the
fix is minimatch 11, a major bump eslint does not accept). CI runs `pnpm audit --audit-level high`.

## 6. Open items for the owner

- X9: rotate the Campay demo credentials; live keys only in the production secret store.
- T9a m5: accept the 15-min role window, or ask for a DB role re-check on destructive admin actions.
- Decide on a WAF/proxy limit for anonymous catalogue traffic if needed after launch.
- One Neon role for every service: each service can read the other schemas. A role per service (its own schema only, R1) would contain a compromised service; it costs six database URLs to manage.
