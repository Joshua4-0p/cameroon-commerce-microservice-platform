import { createPrismaClient } from "@repo/database";

/**
 * After the whole run: unpublished catalog events whose edition or import job no longer exists are deleted. Each test
 * file deletes its own rows, but a cleanup that stopped half-way (Neon reset, hook timeout, aborted run) followed by a
 * removal of the tagged books left orphans that the next stack start published as real staff notifications (T9a: 26).
 * Production never deletes editions or jobs, so an orphan here is always test data.
 */
export async function teardown() {
  if (!process.env.DATABASE_URL) return;
  const db = createPrismaClient();
  try {
    const n = await db.$executeRaw`
      DELETE FROM catalog."OutboxEvent" e
      WHERE e."publishedAt" IS NULL AND e.type IN ('stock.low', 'stock.out', 'catalog.bulk_import.requested', 'import.completed')
        AND NOT EXISTS (SELECT 1 FROM catalog."ProductVariant" v WHERE v.id = e."aggregateId")
        AND NOT EXISTS (SELECT 1 FROM catalog."BulkImportJob" j WHERE j.id = e."aggregateId")`;
    if (n) console.log(`removed ${n} unpublished catalog event(s) of deleted test data`);
  } finally {
    await db.$disconnect();
  }
}
