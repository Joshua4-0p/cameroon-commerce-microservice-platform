-- Phase 4: Cameroon location tree (COUNTRY root, FR/EN names, slug, active, order), shipping rates with ETA range,
-- address book (one default per user), orders audit log. orders.Location and orders.ShippingRate were empty.

-- AlterEnum
ALTER TYPE "orders"."LocationLevel" ADD VALUE 'COUNTRY';

-- DropForeignKey
ALTER TABLE "orders"."Location" DROP CONSTRAINT "Location_parentId_fkey";

-- DropIndex
DROP INDEX "orders"."Location_parentId_name_key";

-- AlterTable
ALTER TABLE "orders"."Location" ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "nameEn" TEXT,
ADD COLUMN     "slug" TEXT NOT NULL,
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL;

-- AlterTable
ALTER TABLE "orders"."ShippingRate" DROP COLUMN "etaDays",
ADD COLUMN     "etaMaxDays" INTEGER NOT NULL,
ADD COLUMN     "etaMinDays" INTEGER NOT NULL,
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "orders"."Address" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT,
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT NOT NULL,
    "regionId" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "subdivisionId" TEXT,
    "cityId" TEXT NOT NULL,
    "quarterId" TEXT,
    "quarterText" TEXT,
    "landmark" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Address_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders"."AuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Address_userId_createdAt_idx" ON "orders"."Address"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Address_one_default_per_user_key" ON "orders"."Address"("userId") WHERE ("isDefault" = true);

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_idx" ON "orders"."AuditLog"("entity", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_idx" ON "orders"."AuditLog"("actorId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "orders"."AuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Location_parentId_slug_key" ON "orders"."Location"("parentId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "Location_one_root_key" ON "orders"."Location"("level") WHERE ("parentId" IS NULL);

-- AddForeignKey
ALTER TABLE "orders"."Location" ADD CONSTRAINT "Location_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "orders"."Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders"."Address" ADD CONSTRAINT "Address_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "orders"."Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders"."Address" ADD CONSTRAINT "Address_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "orders"."Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders"."Address" ADD CONSTRAINT "Address_subdivisionId_fkey" FOREIGN KEY ("subdivisionId") REFERENCES "orders"."Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders"."Address" ADD CONSTRAINT "Address_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "orders"."Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders"."Address" ADD CONSTRAINT "Address_quarterId_fkey" FOREIGN KEY ("quarterId") REFERENCES "orders"."Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

