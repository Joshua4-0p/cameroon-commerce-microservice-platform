-- AlterTable
ALTER TABLE "catalog"."OutboxEvent" ADD COLUMN     "correlationId" TEXT;

-- AlterTable
ALTER TABLE "orders"."OutboxEvent" ADD COLUMN     "correlationId" TEXT;

-- AlterTable
ALTER TABLE "payments"."OutboxEvent" ADD COLUMN     "correlationId" TEXT;
