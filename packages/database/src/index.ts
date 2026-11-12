import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export * from "./generated/prisma/client.js";

/** One client per service process. Runtime uses Neon's POOLED url. */
export function createPrismaClient(url = process.env.DATABASE_URL): PrismaClient {
  if (!url) throw new Error("DATABASE_URL is not set");
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }),
    // Neon cold starts / first TLS connect can exceed Prisma's 2 s default wait for a transaction connection.
    transactionOptions: { maxWait: 10_000, timeout: 15_000 },
  });
}
