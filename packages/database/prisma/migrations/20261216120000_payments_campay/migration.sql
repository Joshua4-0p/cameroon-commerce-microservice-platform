-- DropIndex
DROP INDEX "payments"."Payment_idempotencyKey_key";

-- DropIndex
DROP INDEX "payments"."Payment_status_createdAt_idx";

-- AlterTable
ALTER TABLE "orders"."Order" ADD COLUMN     "paymentId" TEXT;

-- AlterTable
ALTER TABLE "payments"."Payment" ADD COLUMN     "chargedXaf" INTEGER NOT NULL,
ADD COLUMN     "checks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "expiresAt" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "needsRefund" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "nextCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "orderSyncedAt" TIMESTAMP(3),
ADD COLUMN     "refundReason" TEXT,
ADD COLUMN     "ussdCode" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Order_paymentId_key" ON "orders"."Order"("paymentId");

-- CreateIndex
CREATE INDEX "Payment_status_nextCheckAt_idx" ON "payments"."Payment"("status", "nextCheckAt");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_userId_idempotencyKey_key" ON "payments"."Payment"("userId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_one_pending_per_order_key" ON "payments"."Payment"("orderId") WHERE ("status" = 'PENDING');


-- Amounts are positive integer XAF (U2); not expressible in the Prisma schema.
ALTER TABLE "payments"."Payment" ADD CONSTRAINT "Payment_amounts_positive" CHECK ("amountXaf" > 0 AND "chargedXaf" > 0);
