# Load tests (T10a)

Four scripts. Three are [k6](https://k6.io) scripts, run here through Docker so nothing is installed. The chat one is
a Node script. Run them against a **local or staging stack that uses the fake Campay** (port 9911), never against live
Campay keys: the checkout script starts real payment prompts when `PAY=1`.

| Script | What it does | Main knobs (env) |
|---|---|---|
| `catalog.js` | categories, product lists (page, filter, search), a product, then the home and product pages of the web app | `VUS` (20), `DURATION` (1m), `WEB=0` to skip the Next pages |
| `checkout.js` | `USERS` new customers (`E2E Playwright load ...`) each add one copy to the cart and check out to Douala, `ITERATIONS` times; `PAY=1` also starts an Orange Money payment | `USERS` (5, max 15), `ITERATIONS` (3), `PAY`, `MIN_STOCK` (20) |
| `webhooks.js` | a burst of signed Campay webhooks for unknown payments (404), 10 % forged (401) | `RATE` per second (100), `DURATION` (20s), `WEBHOOK_KEY` (`e2e`) |
| `chat-sockets.mjs` | N customer sockets on `/chat`, each with its messaging-service stream, held open | args `N` (1000) `holdSeconds` (30); `GATEWAY_URL`, `ORIGIN` |

All k6 scripts take `API_URL` (default `http://localhost:8080/api`); `catalog.js` also `WEB_URL` (`http://localhost:3000`).

## Running

```sh
# k6 in Docker: the stack runs on the host, so point at host.docker.internal
docker run --rm -i -v "$PWD/loadtest:/s" -e API_URL=http://host.docker.internal:8080/api \
  -e WEB_URL=http://host.docker.internal:3000 grafana/k6 run /s/catalog.js
docker run --rm -i -v "$PWD/loadtest:/s" -e API_URL=http://host.docker.internal:8080/api -e USERS=5 grafana/k6 run /s/checkout.js
docker run --rm -i -v "$PWD/loadtest:/s" -e API_URL=http://host.docker.internal:8080/api -e RATE=200 grafana/k6 run /s/webhooks.js

# chat: the gateway must allow N handshakes per minute from one IP (default 120)
WS_HANDSHAKES_PER_MINUTE=2000 node apps/api-gateway/dist/main.js   # (or however the stack is started)
node loadtest/chat-sockets.mjs 1000 30
```

Each k6 run ends with its summary (p95 per tag, failed requests, checks) and exits non-zero when a threshold fails.

## Before and after

- `checkout.js` needs an edition with more than `MIN_STOCK` copies available; each order holds its copy until it is paid or
  expires (then the stock comes back by itself). The customers it creates stay in the database (dev/staging only).
- The sign-up limit (20 per minute per IP) caps `USERS`; payment initiate is limited to 6 per user per 5 minutes.
- `chat-sockets.mjs` reads `JWT_ACCESS_SECRET` from the repo `.env` to mint 15-minute customer tokens for users that
  do not exist; it never starts a conversation, so nothing is written.
- `webhooks.js` writes nothing: every webhook is rejected (401) or names no payment (404).

## Cleanup (after every checkout run)

The checkout customers are named `E2E Playwright load ...`, so the E2E cleanup removes them with their carts,
addresses, orders, payments, notifications and reservations, and puts sold copies back on hand. Run it while
product-service and order-service are still up (their sweepers release the reserved copies), and before pointing a
payment-service at another Campay (it would query the fake references there):

```sh
pnpm --filter @repo/database build && E2E_CLEANUP_ALLOWED=1 pnpm --filter web-frontend e2e:cleanup
```

The script deletes paid orders and payments, so it refuses to run unless `E2E_CLEANUP_ALLOWED=1` is set in the shell
that starts it (a `.env` file does not count), and always when `NODE_ENV=production`. Only ever point it at a local,
staging or CI database.

## Targets (R1 launch)

Rough targets for one small VM running everything (2 vCPU, 4 GB): catalog p95 under 500 ms at 20 browsing users;
checkout p95 under 2 s; 100 webhooks/s with no 5xx; 1,000 chat sockets held with no drops. The results of the local
run are in the T10a report.
