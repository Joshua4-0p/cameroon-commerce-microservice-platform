import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export * from "./generated/prisma/client.js";

/** Model reads: safe to send again after a dropped connection (nothing can have been half-written). */
const READS = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]);

/**
 * One client per service process. Runtime uses Neon's POOLED url. `correlationId`: read on every outbox insert
 * (`<schema>OutboxEvent` create/createMany) and stored on the row, so the event carries the id of the request that
 * caused it (R8).
 */
export function createPrismaClient(url = process.env.DATABASE_URL, correlationId?: () => string | undefined): PrismaClient {
  if (!url) throw new Error("DATABASE_URL is not set");
  const warn = (err: Error) => console.warn(`[database] connection error: ${err.message}`);
  const client = new PrismaClient({
    adapter: new PrismaPg(
      // Neon closes connections when an idle compute scales to zero (5 min); the pool drops its idle clients
      // long before that (10 s, also node-postgres' default, stated here so it cannot drift past Neon's cut-off).
      { connectionString: url, idleTimeoutMillis: 10_000 },
      // A connection the server closes emits 'error': pg-pool discards that client; log it instead of crashing.
      { onPoolError: warn, onConnectionError: warn },
    ),
    // Neon cold starts / first TLS connect can exceed Prisma's 2 s default wait for a transaction connection.
    transactionOptions: { maxWait: 10_000, timeout: 15_000 },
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
