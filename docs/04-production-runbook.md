# Production runbook — Release 1

Step-by-step for the owner (or whoever operates production). Nothing here has been run: Phase 10 created no
production resource (ruling). Each step says what to decide, what to run, and how to check it. Commands use the AWS CLI,
the Neon console/CLI and Docker; replace `<...>` placeholders. Never paste secrets into chat or commit them.

Contents: 1 Production database · 2 Hosting · 3 HTTPS, domain, webhook · 4 Campay live · 5 S3 + CloudFront + IAM ·
6 Secrets and rotation · 7 Rotate demo credentials (X9) · 8 Deploy, migrate, roll back · 9 Backups and PITR drill ·
10 Monitoring and alerts · 11 Launch checklist (Phase 10 Exit)

---

## 1. Production database (R9, X2, X4)

1. Neon console → **New project** `ecommerce-prod`, region **AWS Europe Central 1 (Frankfurt)**, **Postgres 18** (as dev:
   the services call the built-in `uuidv7()`, which Postgres 17 does not have), database `ecommerce`. Plan with point-in-time restore of at least 7 days (Launch plan or above).
2. Compute: autoscaling 0.25–2 CU; **disable scale-to-zero** on the production branch (the first request after idle
   would otherwise wait for a cold start; dev measured 1–3 s).
3. Copy the two connection strings (Dashboard → Connect): **pooled** (`-pooler` host) → `DATABASE_URL`, **direct** →
   `DATABASE_URL_UNPOOLED`. Write `sslmode=verify-full` in `DATABASE_URL` (X4; the services also upgrade a `require`
   URL to `verify-full` by themselves). Keep `sslmode=require` on `DATABASE_URL_UNPOOLED` if the Prisma CLI refuses
   `verify-full` (it is only used by migrations).
4. Protect the branch: Neon → Branches → `main` → **Protected**. Optional: IP allow list = the VM's public IP.
5. Apply the schema and seed (from a trusted machine or the `migrator` image, §8). The commands read the repo-root
   `.env`, but a variable already set in the shell wins: point this shell at production first (and allow this
   machine's IP if the allow list of step 4 is on):
   ```sh
   # A fresh clone first: the seeds import the built workspace packages and the generated Prisma client.
   pnpm install --frozen-lockfile
   pnpm turbo run build --filter=auth-service --filter=order-service --filter=product-service
   export NODE_ENV=production DATABASE_URL='<production pooled URL>' DATABASE_URL_UNPOOLED='<production direct URL>'
   pnpm --filter @repo/database exec prisma migrate deploy
   pnpm --filter @repo/database exec prisma migrate status         # must say "Database schema is up to date"
   pnpm --filter auth-service seed:admin                            # SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD / SEED_ADMIN_NAME
   pnpm --filter order-service seed:locations                       # Cameroon tree + the national default rate (3 000 FCFA)
   pnpm --filter product-service seed:categories                    # category tree
   ```
   With `NODE_ENV=production` the location seed writes only the national default rate (dev also gets the Phase 4 demo
   rates for Douala and Bonamoussadi): set the real city and quarter rates in Admin → Delivery fees before launch. The
   `migrator` image cannot seed (it holds only `@repo/database`). Never run `e2e:cleanup` in this shell: it refuses under
   `NODE_ENV=production` and without `E2E_CLEANUP_ALLOWED=1`, and it must only ever see a dev, staging or CI database.
   The demo catalogue seed (`demo-seed`) is for dev only; production books come from the admin or the bulk import.
   Give the seeded admin a real email only once EmailJS is meant to send for real.
6. Check: `GET /api/health/ready` returns 200 once the services point at it.

**Migration safety (X2).** Every schema change: create it on a Neon **branch** of production (`prisma migrate dev`
against the branch URL, or CI's branch per run), review the SQL, then `migrate deploy` on production during a quiet
moment. If a deploy fails half way: `prisma migrate status` shows the failed migration; restore the database to the
timestamp just before it (§9) rather than hand-editing, fix the migration, deploy again. Never `migrate reset` in
production.

## 2. Hosting (decision needed, §8 of the plan)

| Option | Fits when | Notes |
|---|---|---|
| **One VM + Docker Compose** (recommended to start) | one region, low/medium traffic | e.g. Hetzner `fsn1` (Falkenstein, next to Neon Frankfurt) CX32 (4 vCPU / 8 GB) or AWS `t3.large` in eu-central-1. `docker-compose.prod.yml` in the repo. Cheapest, simplest; one machine = downtime on host failure (restart policy + nightly image backup is enough at this scale) |
| Fly.io (region `fra`) | want managed deploys, several small machines | one app per service, private 6PN network for gRPC (keep `GRPC_BIND_HOST=::`), Fly Postgres not needed (Neon) |
| Railway (EU West) | want a UI and git deploys | private networking between services; check the region is close to Frankfurt |

Kubernetes is not needed at this scale. Whatever the choice, host in or next to **Frankfurt**: every request makes
several database round trips (checkout ~20), so latency to Neon dominates.

### Single VM with compose

1. Create the VM (Ubuntu 24.04 LTS), SSH key only, firewall: allow 22 (your IP only), 80, 443. Nothing else.
2. Install Docker Engine + compose plugin. Create a deploy user in the `docker` group.
3. Clone the repo (or copy `docker-compose.prod.yml` + `Caddyfile`), create `/srv/ecommerce/.env.production`
   (mode 600, **owned by the deploy user** that runs compose, who must be able to read it) from `.env.example` with
   production values (§6), plus `PUBLIC_URL`, `REDIS_PASSWORD` and `RABBITMQ_PASSWORD` (`openssl rand -hex 32`: they go
   inside URLs, so hex only), and the optional footer contact values `CONTACT_PHONE`, `CONTACT_WHATSAPP`,
   `CONTACT_EMAIL` (web build args `NEXT_PUBLIC_CONTACT_*`: rebuild the web image after changing them; a link shows only
   when its value is set). `AWS_REGION` must be the bucket's region (compose defaults to `eu-central-1`; the dev bucket
   is in `us-east-1`). Compose reads this file for `${...}`
   substitution only; each container receives just the variables its service lists (map in §6).
4. Build on the VM or in CI and pull from a registry (decision; no registry exists yet):
   `docker compose -f docker-compose.prod.yml --env-file .env.production build`.
5. `docker compose -f docker-compose.prod.yml --env-file .env.production up -d`. Only Caddy publishes ports (80/443);
   the gateway and the services are on the internal network, gRPC bound to `0.0.0.0` inside it, never published.
6. Check `https://<domain>/api/health/ready` and the storefront.

## 3. HTTPS, domain and webhook URL

1. DNS: `A <domain>` → VM IP (and `www` if wanted). The storefront and the API share one origin: Caddy routes `/api/*`
   and `/socket.io/*` to the gateway, everything else to Next (the cookies are then first-party and `SameSite=Lax` works).
2. Caddy obtains and renews Let's Encrypt certificates by itself (`Caddyfile` in the repo, edit the domain).
3. Env for one origin: set **`PUBLIC_URL=https://<domain>`** in `.env.production`. `docker-compose.prod.yml` derives
   `CORS_ORIGIN`, `WEB_URL`, `SITE_URL`, `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` from it and hard-codes
   `API_INTERNAL_URL=http://api-gateway:8080/api` and `TRUST_PROXY=1` (one proxy: Caddy); setting those yourself does
   nothing. The `NEXT_PUBLIC_*` values are baked at build time: rebuild the web image after changing `PUBLIC_URL`.
4. Campay webhook URL (Campay dashboard → your app → Webhook): `https://<domain>/api/webhooks/campay`, method GET.
   Check with a test payment (§11): the payment-service log shows `payment <id> -> SUCCESSFUL` within seconds.

## 4. Campay live switch (X9)

Before switching, the demo can be exercised end to end with Campay's sandbox payer numbers (max 100 XAF, real numbers
get ER101 on the demo): `237677777777` MTN success, `237677777770` MTN failure, `237699999999` Orange success,
`237699999990` Orange failure. The sandbox reports `0.00` as the amount of a success; payment-service accepts that on
demo.campay.net only, never on the live API.

1. Ask Campay to activate live collections on the account (and disbursement for refunds later, F29).
2. In the production secret store only: `CAMPAY_BASE_URL=https://www.campay.net/api`, the live `CAMPAY_APP_USERNAME`,
   `CAMPAY_APP_PASSWORD` (or `CAMPAY_PERMANENT_TOKEN`), `CAMPAY_WEBHOOK_KEY` from the live app.
3. **Unset `CAMPAY_TEST_AMOUNT_XAF`** (empty or absent). payment-service refuses to start with a test amount against the
   live URL: if it does not start, this is why.
4. Restart payment-service; `GET /api/payments/options` must return `testMode: false`.

## 5. S3 for production (R7, X7, X8)

Bucket: the existing one or a new `ecommerce-prod-<suffix>` in the same region as the hosting (eu-central-1 if on AWS).

1. **CloudFront with Origin Access Control**
   - CloudFront → Create distribution → origin = the bucket (REST endpoint, not website), Origin access = **Origin
     access control (OAC)**, create a new OAC (sign requests).
   - Behaviour: path pattern `public/*` (default behaviour may deny), viewer protocol = redirect to HTTPS, cache policy
     `CachingOptimized`, allowed methods GET/HEAD. Compress on.
   - Optional custom domain `media.<domain>` with an ACM certificate in **us-east-1**.
   - Copy the bucket policy CloudFront proposes (allows `cloudfront.amazonaws.com` with `AWS:SourceArn` = the
     distribution) and **replace** the current public-read statement with it:
     ```json
     { "Version": "2012-10-17", "Statement": [{
         "Sid": "CloudFrontReadPublic", "Effect": "Allow",
         "Principal": { "Service": "cloudfront.amazonaws.com" },
         "Action": "s3:GetObject", "Resource": "arn:aws:s3:::<bucket>/public/*",
         "Condition": { "StringEquals": { "AWS:SourceArn": "arn:aws:cloudfront::<account>:distribution/<id>" } } }] }
     ```
   - Turn **Block all public access** back on for the bucket.
   - Env: `S3_PUBLIC_BASE_URL=https://<distribution>.cloudfront.net` (or `https://media.<domain>`),
     rebuild the web image (`docker-compose.prod.yml` passes the same value as `NEXT_PUBLIC_MEDIA_BASE_URL`: next/image
     only serves covers under it). Existing image URLs in the database still name the old S3 host, which answers 403
     once the bucket is private: rewrite them once, in the same window as the switch (SQL `replace()` on `catalog."Product"."imageUrls"`,
     `catalog."Category"."imageUrl"` and `orders."OrderItem"."imageUrl"`, on a branch first).
2. **Least-privilege IAM** — a role for the VM (EC2 instance profile) or, off AWS, a dedicated IAM user with access keys
   in the secret store. Policy:
   ```json
   { "Version": "2012-10-17", "Statement": [{
       "Effect": "Allow",
       "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
       "Resource": "arn:aws:s3:::<bucket>/*" }] }
   ```
   Used by the gateway (presigned uploads/downloads) and product-service (reads `private/imports/`, writes
   `private/import-reports/`). Delete any personal access key used during development.
3. **CORS** on the bucket (browsers upload straight to S3):
   ```json
   [{ "AllowedOrigins": ["https://<domain>"], "AllowedMethods": ["POST", "GET"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 3000 }]
   ```
4. **Lifecycle rules**: expire `private/imports/` and `private/import-reports/` after 30 days (two rules, prefix filter).
5. Check: upload a book image in the admin, open the book page: the image URL is on the CloudFront domain; a direct
   `https://<bucket>.s3.<region>.amazonaws.com/public/...` request is 403.

## 6. Secrets and rotation

| Secret | Where used | Rotation |
|---|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | the six gRPC services (not the gateway, not web) / migrations | Neon → Roles → reset password; update env; restart |
| `REDIS_PASSWORD` (in `REDIS_URL`) | redis, gateway, messaging-service | change it; `up -d` restarts the three |
| `RABBITMQ_PASSWORD` (in `RABBITMQ_URL`) | rabbitmq, product/order/payment/notification services | `rabbitmqctl change_password`; update env; restart the four (the image only reads it on first start) |
| `JWT_ACCESS_SECRET` (32+ random chars: `openssl rand -base64 48`) | auth-service, gateway | any time; restart both together; users refresh silently |
| `CAMPAY_*` | payment-service | Campay dashboard; restart payment-service; the webhook key must match the app |
| `AWS_*` (only if no role) | gateway, product-service | IAM → create a new key, deploy, delete the old one |
| `EMAILJS_*` | notification-service | EmailJS → Account → Security |
| `SEED_ADMIN_PASSWORD` | the first seed only | change the admin password in the app afterwards; remove from env |
| `NEON_API_KEY` (CI) | GitHub secrets | Neon → Account → API keys |

Keep them in the host's secret store (or `/srv/ecommerce/.env.production`, mode 600). Never in the image, never in git.

**Who gets what** (`docker-compose.prod.yml`, no `env_file` anywhere: each service lists its variables):

| Container | Secrets it receives | Networks |
|---|---|---|
| web-frontend | none (public URLs only) | edge |
| api-gateway | `JWT_ACCESS_SECRET`, `REDIS_URL`, `AWS_*` | edge, internal |
| auth-service | `DATABASE_URL`, `JWT_ACCESS_SECRET` | internal |
| product-service | `DATABASE_URL`, `RABBITMQ_URL`, `AWS_*` | internal |
| order-service | `DATABASE_URL`, `RABBITMQ_URL` | internal |
| payment-service | `DATABASE_URL`, `RABBITMQ_URL`, `CAMPAY_*` | internal |
| messaging-service | `DATABASE_URL`, `REDIS_URL` | internal |
| notification-service | `DATABASE_URL`, `RABBITMQ_URL`, `EMAILJS_*` | internal |
| redis / rabbitmq | their own password | internal |

A service that starts reading a new secret must get it added to its own `environment:` list in the compose file, and to
the `requireEnv` list in its `main.ts` when it cannot work without it. With `NODE_ENV=production` every service refuses
to start when one of its required variables is missing (`missing configuration: ...` in its log), and the gateway and
auth-service refuse a `JWT_ACCESS_SECRET` shorter than 32 characters or still the `.env.example` placeholder.

## 7. Rotate the demo credentials (X9)

The Campay demo username/password/webhook key were shared in a chat: in the Campay demo dashboard, regenerate the app
password and webhook key, update the dev `.env`, and never reuse them for live.

## 8. Deploy, migrate, roll back

**Release** (single VM):
1. Tag the commit: `git tag r1.0.0 && git push --tags` (when pushing is allowed).
2. Migrations first, if the release has any: `docker build --target migrator --build-arg APP=auth-service -t ecommerce-migrator .`
   then `docker run --rm -e DATABASE_URL_UNPOOLED="$DATABASE_URL_UNPOOLED" ecommerce-migrator` (runs `migrate deploy` +
   `migrate status`; give it the database URL only, not the whole secrets file).
   Migrations must stay backward compatible with the running version (add columns nullable, backfill later, drop in a
   later release), so the old services keep working until the new ones start.
3. `docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build` (or pull tagged images).
4. Smoke test (§11 short list); watch the error rate for 15 minutes.

**Rollback** (rehearse once before launch):
1. Code: `git checkout r<previous>` and `up -d --build` (or retag the previous images). Keep the previous images: build
   with tags (`IMAGE_TAG=r1.0.0`) instead of `latest`.
2. Database: a backward-compatible migration needs no rollback. If a migration broke data, restore with PITR (§9) to a
   branch at the time before the deploy, check it, then promote it (Neon → branch → **Set as default** or reset `main`
   from it) and point `DATABASE_URL` at it.
3. Note the RabbitMQ queues survive restarts (durable): no event is lost by a rollback; consumers are idempotent.

## 9. Backups and the PITR restore drill

Neon keeps the history window of the plan (7 days+). Drill, once before launch and then quarterly:
1. Note a time T and a fact (e.g. the newest order number).
2. Neon → Branches → **Create branch** from `main` at **a point in time** T (or "Restore" → to a new branch).
3. Connect to the branch (`psql <branch url>`) and check the fact (`SELECT max(number) FROM orders."Order"`).
4. Point a local stack at the branch URL and open the admin: data as of T. Record how long it took (target < 30 min).
5. Delete the branch.

Also back up off Neon weekly if the owner wants a second copy: `pg_dump --format=custom "$DATABASE_URL_UNPOOLED"` to
an encrypted bucket with a lifecycle rule.

## 10. Monitoring and alerts (R8)

What the code gives:
- **Health**: `GET /api/health` (gateway alive) and `GET /api/health/ready`: 200 only when every service answers its gRPC
  health check SERVING, which means the process is up, `SELECT 1` on Neon works and (for the services that use it) the
  RabbitMQ connection is up, probed every 15 s. It does **not** cover Redis (rate limits, Socket.IO, chat fan-out) or
  Campay/EmailJS/S3: the error-rate alert (2.) catches those. The compose file also has Docker healthchecks on the
  gateway (`/api/health`) and web (`/robots.txt`).
- **Logs**: one JSON line per event on stdout (pino): `level`, `time`, `service`, `correlationId`, `msg`. The gateway
  writes one access line per request (`method`, `path`, `status`, `ms`) and sends `X-Correlation-Id` back; the same id
  is on every log line of that request in every service and in every event consumer it triggered. Search one id to follow
  an order from checkout to the payment and the admin notification.
- **Traces** (optional): set `OTEL_EXPORTER_OTLP_ENDPOINT` (e.g. a Grafana Cloud, Honeycomb or self-hosted Jaeger OTLP
  endpoint, plus `OTEL_EXPORTER_OTLP_HEADERS` for its key) on the gateway and the services: HTTP and gRPC spans, one trace
  per request across services. Off when unset (no overhead).

Set up (pick one log destination: Grafana Cloud Loki free tier, Better Stack, or Axiom; ship with their Docker logging
driver or Vector/Promtail reading `docker logs`):
1. **Uptime**: an external checker (UptimeRobot, Better Stack, Grafana synthetic) on `https://<domain>/api/health/ready`
   every minute from Europe; alert after 2 failures. Second check on `https://<domain>/` (storefront).
2. **Error rate**: alert when gateway access lines with `status >= 500` exceed 2 % of requests over 5 minutes (or > 10
   in 5 minutes at low traffic). LogQL example:
   `sum(count_over_time({service="api-gateway"} | json | status >= 500 [5m])) / sum(count_over_time({service="api-gateway"} | json | msg="request" [5m])) > 0.02`
3. **Dead letters**: alert on any line with `alert="dead_letter"` (a paid order not marked paid, stock not returned, a
   refund not flagged). Paid events are re-sent by payment-service on their own; stock returns are not. Production's
   `rabbitmq:4-alpine` has no management UI or shovel, so for a recovery enable them for the occasion:
   ```sh
   docker compose -f docker-compose.prod.yml exec rabbitmq rabbitmq-plugins enable rabbitmq_management rabbitmq_shovel rabbitmq_shovel_management
   ssh -L 15672:<rabbitmq container IP>:15672 deploy@<vm>     # the port is never published; container IP from `docker inspect`
   ```
   Then open http://localhost:15672 (the `RABBITMQ_USER` account), inspect `<queue>.dead`, fix the cause, and move the
   messages back with a shovel to `<queue>`. `docker compose exec rabbitmq rabbitmqctl list_queues` shows counts
   without the UI. Disable the plugins afterwards (`rabbitmq-plugins disable ...`).
4. **Money alerts**: alert on any `msg` containing `ADMIN ALERT` (refunds needed, a payment whose order never became PAID).
5. **Gateway timeouts**: `status = 504` lines mean a service exceeded `GRPC_DEADLINE_MS` (default 15 s): look at that
   service's logs for the same `correlationId`.
6. Host: disk > 80 %, memory > 90 % (the provider's monitoring, or node-exporter).

`LOG_LEVEL` (default `info`) can be raised to `debug` per service while investigating.

## 11. Launch checklist (Phase 10 Exit)

- [ ] **Staging rehearsal, once** (the production path has never run end to end): on a staging VM or locally, build every
      image (`docker compose -f docker-compose.prod.yml build`, plus the `migrator` target), run the migrator against a
      Neon **branch** of production, `docker compose -f docker-compose.prod.yml --env-file .env.staging up -d`, wait
      for every container to be healthy, then smoke test over HTTPS: storefront, sign-in, checkout with the fake or
      demo Campay, an admin toast, a chat message, `/api/health/ready` 200. Fix and repeat until clean.
- [ ] §1 database ready, migrations applied, `migrate status` clean, seeds done, real delivery rates set, PITR drill done.
- [ ] §2/§3 VM up, HTTPS valid, `/api/health/ready` 200, storefront loads on a phone over 3G.
- [ ] §5 images served from CloudFront, bucket not public, IAM least privilege, CORS, lifecycle rules.
- [ ] §6/§7 every secret production-only; demo credentials rotated.
- [ ] §10 uptime, error-rate, dead-letter and ADMIN ALERT alerts firing to a phone (test each once).
- [ ] §4 Campay live; **a real small MoMo payment and a real Orange Money payment** go to PAID, the admin gets both
      notifications, refunds of these two handled by hand.
- [ ] §8 rollback rehearsed (deploy the previous tag and back).
- [ ] Release 1 ships.
