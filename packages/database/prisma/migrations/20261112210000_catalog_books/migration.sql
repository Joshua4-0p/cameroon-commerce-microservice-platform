-- Dev catalog tables were empty when this ran (the plan's schema change moves stock to editions).

-- Full-text search (F16 basic): accent-insensitive ("etranger" finds "L'Étranger"), no stemming
-- ('simple'), so French and English titles behave the same. Generated columns need an IMMUTABLE
-- expression, and unaccent()/array_to_string() are only STABLE, hence this wrapper.
CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;
CREATE FUNCTION "catalog".product_search_vector(title TEXT, subtitle TEXT, authors TEXT[]) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT to_tsvector('simple'::regconfig, public.unaccent('public.unaccent'::regdictionary,
    coalesce(title, '') || ' ' || coalesce(subtitle, '') || ' ' || coalesce(array_to_string(authors, ' '), ''))) $$;

-- CreateEnum
CREATE TYPE "catalog"."BookFormat" AS ENUM ('PAPERBACK', 'HARDCOVER', 'POCKET');

-- DropForeignKey
ALTER TABLE "catalog"."StockMovement" DROP CONSTRAINT "StockMovement_productId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."StockReservation" DROP CONSTRAINT "StockReservation_productId_fkey";

-- DropIndex
DROP INDEX "catalog"."Product_sku_key";

-- DropIndex
DROP INDEX "catalog"."StockMovement_productId_createdAt_idx";

-- DropIndex
DROP INDEX "catalog"."StockReservation_orderId_productId_key";

-- AlterTable
ALTER TABLE "catalog"."Category" DROP COLUMN "name",
ADD COLUMN     "nameEn" TEXT NOT NULL,
ADD COLUMN     "nameFr" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "catalog"."Product" DROP COLUMN "lowStockThreshold",
DROP COLUMN "name",
DROP COLUMN "sku",
DROP COLUMN "stockOnHand",
DROP COLUMN "stockReserved",
ADD COLUMN     "authors" TEXT[],
ADD COLUMN     "pageCount" INTEGER,
ADD COLUMN     "publishedYear" INTEGER,
ADD COLUMN     "publisher" TEXT,
ADD COLUMN     "subtitle" TEXT,
ADD COLUMN     "title" TEXT NOT NULL;
ALTER TABLE "catalog"."Product" ADD COLUMN "search" tsvector GENERATED ALWAYS AS ("catalog".product_search_vector("title", "subtitle", "authors")) STORED;

-- AlterTable
ALTER TABLE "catalog"."StockMovement" DROP COLUMN "productId",
ADD COLUMN     "variantId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "catalog"."StockReservation" DROP COLUMN "productId",
ADD COLUMN     "variantId" TEXT NOT NULL;

-- CreateTable
CREATE TABLE "catalog"."ProductVariant" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "format" "catalog"."BookFormat" NOT NULL,
    "language" TEXT NOT NULL,
    "isbn13" TEXT NOT NULL,
    "priceXaf" INTEGER,
    "stockOnHand" INTEGER NOT NULL DEFAULT 0,
    "stockReserved" INTEGER NOT NULL DEFAULT 0,
    "lowStockThreshold" INTEGER NOT NULL DEFAULT 5,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog"."AuditLog" (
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
CREATE UNIQUE INDEX "ProductVariant_isbn13_key" ON "catalog"."ProductVariant"("isbn13");

-- CreateIndex
CREATE INDEX "ProductVariant_productId_idx" ON "catalog"."ProductVariant"("productId");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_idx" ON "catalog"."AuditLog"("entity", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_idx" ON "catalog"."AuditLog"("actorId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "catalog"."AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "Category_parentId_sortOrder_idx" ON "catalog"."Category"("parentId", "sortOrder");

-- CreateIndex
CREATE INDEX "Product_search_idx" ON "catalog"."Product" USING GIN ("search");

-- CreateIndex
CREATE INDEX "StockMovement_variantId_createdAt_idx" ON "catalog"."StockMovement"("variantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StockReservation_orderId_variantId_key" ON "catalog"."StockReservation"("orderId", "variantId");

-- AddForeignKey
ALTER TABLE "catalog"."ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "catalog"."Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog"."StockMovement" ADD CONSTRAINT "StockMovement_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "catalog"."ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog"."StockReservation" ADD CONSTRAINT "StockReservation_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "catalog"."ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Stock can never go negative and never more is reserved than is on hand.
ALTER TABLE "catalog"."ProductVariant" ADD CONSTRAINT "ProductVariant_stock_check" CHECK ("stockReserved" >= 0 AND "stockOnHand" >= "stockReserved");
ALTER TABLE "catalog"."ProductVariant" ADD CONSTRAINT "ProductVariant_price_check" CHECK (("priceXaf" IS NULL OR "priceXaf" >= 0) AND "lowStockThreshold" >= 0);
ALTER TABLE "catalog"."Product" ADD CONSTRAINT "Product_price_check" CHECK ("priceXaf" >= 0);
