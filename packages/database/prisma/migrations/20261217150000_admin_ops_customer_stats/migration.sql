-- AlterEnum
ALTER TYPE "catalog"."ReservationStatus" ADD VALUE 'RETURNED';

-- AlterTable
ALTER TABLE "orders"."Order" ADD COLUMN     "paidAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "orders"."CustomerStats" (
    "userId" TEXT NOT NULL,
    "ordersCount" INTEGER NOT NULL,
    "totalSpentXaf" INTEGER NOT NULL,
    "lastOrderAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerStats_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "CustomerStats_totalSpentXaf_idx" ON "orders"."CustomerStats"("totalSpentXaf");

-- CreateIndex
CREATE INDEX "CustomerStats_lastOrderAt_idx" ON "orders"."CustomerStats"("lastOrderAt");

-- CreateIndex
CREATE INDEX "Order_paidAt_idx" ON "orders"."Order"("paidAt");


-- Backfill (Phase 9): paidAt from the status history, then one stats row per user with a paid order.
UPDATE "orders"."Order" o SET "paidAt" = h.at
FROM (SELECT "orderId", min("createdAt") AS at FROM "orders"."OrderStatusHistory" WHERE "toStatus" = 'PAID' GROUP BY "orderId") h
WHERE h."orderId" = o.id;

INSERT INTO "orders"."CustomerStats" ("userId", "ordersCount", "totalSpentXaf", "lastOrderAt", "updatedAt")
SELECT "userId", count(*)::int, sum("totalXaf")::int, max("createdAt"), now()
FROM "orders"."Order" WHERE "paidAt" IS NOT NULL GROUP BY "userId";
