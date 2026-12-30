import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export * from "./generated/prisma/client.js";

/** Model reads: safe to send again after a dropped connection (nothing can have been half-written). */
const READS = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]);

/**
 * X4: TLS with certificate AND host-name verification, stated explicitly. A remote URL with no sslmode, or with
 * sslmode=require (which libpq does not verify, and node-postgres plans to stop verifying), becomes
 * sslmode=verify-full; another explicit choice (disable for a local Postgres, verify-ca) and localhost are left alone.
 */
export function withVerifiedTls(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url; // not a URL (a socket path, a key=value string): left to the driver
  }
  if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname)) return url;
  const mode = u.searchParams.get("sslmode");
  if (mode && mode !== "require") return url;
  u.searchParams.set("sslmode", "verify-full");
  return u.toString();
}

/**
 * One client per service process. Runtime uses Neon's POOLED url. `correlationId`: read on every outbox insert
 * (`<schema>OutboxEvent` create/createMany) and stored on the row, so the event carries the id of the request that
 * caused it (R8).
 */
export function createPrismaClient(url = process.env.DATABASE_URL, correlationId?: () => string | undefined): PrismaClient {
  if (!url) throw new Error("DATABASE_URL is not set");
  // Neon's host name has several addresses and Node gives each only 250 ms before trying the next. From Cameroon to
  // us-east-1 a round trip is ~300 ms, so every address but the last was abandoned (+500 ms per connection, and no
  // fallback left). Process-wide: pg has no per-connection option for it.
  setDefaultAutoSelectFamilyAttemptTimeout(2_000);
  // One JSON line like the services' pino logger (level 40 = warn; R8), without making this package depend on it.
  const warn = (err: Error) =>
    process.stdout.write(
      `${JSON.stringify({ level: 40, time: new Date().toISOString(), service: process.env.SERVICE_NAME ?? process.env.npm_package_name, context: "database", msg: `connection error: ${err.message}` })}\n`,
    );
  const client = new PrismaClient({
    adapter: new PrismaPg(
      // Neon closes connections when an idle compute scales to zero (5 min): the pool drops an idle client after
      // 4 min, before that cut-off. Not sooner: a new TLS connection to Neon costs seconds on a slow link (2-12 s
      // measured from Cameroon to us-east-1), so a 10 s idle timeout made most requests after a pause pay for one.
      // A connection attempt that hangs is abandoned after 20 s, so it cannot hold a pool slot indefinitely.
      // TCP keepalive probes start after 10 s of silence (the OS default is 2 h): a connection the network dropped
      // without a reset then errors and leaves the pool, instead of hanging every query sent on it until the deadline.
      { connectionString: withVerifiedTls(url), idleTimeoutMillis: 240_000, connectionTimeoutMillis: 20_000, keepAlive: true, keepAliveInitialDelayMillis: 10_000 },
      // A connection the server closes emits 'error': pg-pool discards that client; log it instead of crashing.
      { onPoolError: warn, onConnectionError: warn },
    ),
    // Neon cold starts / a new TLS connect (up to ~12 s measured on a slow link) exceed Prisma's 2 s default wait for a
    // transaction connection; 15 s covers them (the 20 s pool connect timeout ends a connect that hangs).
    transactionOptions: { maxWait: 15_000, timeout: 15_000 },
  });
  // A connection reset while waking or suspending a Neon compute fails the query on it with P1017 ("Server has
  // closed the connection"). Model reads are retried once on a new connection; writes are not (they may have
  // been applied), so they still report the error.
  return client.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        const id = model?.endsWith("OutboxEvent") ? correlationId?.() : undefined;
        if (id && operation === "create") args = { ...args, data: { correlationId: id, ...(args as { data: object }).data } };
        if (id && operation === "createMany") args = { ...args, data: [(args as { data: object | object[] }).data].flat().map((d) => ({ correlationId: id, ...d })) };
        try {
          return await query(args);
        } catch (e) {
          if (!model || !READS.has(operation) || (e as { code?: unknown }).code !== "P1017") throw e;
          return query(args);
        }
      },
    },
  }) as unknown as PrismaClient; // same API as the base client; the extension only adds the retry
}
