-- Phase 3: inventory adjustments (movement note), bulk import jobs, catalog outbox (stock.low / stock.out).

-- BulkImportJob was never used (0 rows), so its columns are replaced outright.
ALTER TABLE "catalog"."BulkImportJob" DROP COLUMN "errorReportUrl",
DROP COLUMN "fileType",
DROP COLUMN "fileUrl",
DROP COLUMN "successRows",
ADD COLUMN     "createdRows" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "errorReportKey" TEXT,
ADD COLUMN     "errorsPreview" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "fileKey" TEXT NOT NULL,
ADD COLUMN     "processedRows" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "startedAt" TIMESTAMP(3),
ADD COLUMN     "stockChangedRows" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "updatedRows" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "validRows" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "catalog"."StockMovement" ADD COLUMN     "note" TEXT;

-- CreateTable
CREATE TABLE "catalog"."OutboxEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutboxEvent_publishedAt_createdAt_idx" ON "catalog"."OutboxEvent"("publishedAt", "createdAt");
