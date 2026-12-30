-- Phase 5: cart lines are editions (variantId), guest carts keyed by the token's hash, orders with an idempotency key
-- unique per customer, a payment/reservation deadline, item and address snapshots, status history from -> to, and the
-- order number sequence. Every touched table (Cart, CartItem, Order, OrderItem, OrderStatusHistory) was empty.

-- DropIndex
DROP INDEX "orders"."Cart_guestToken_key";

-- DropIndex
DROP INDEX "orders"."CartItem_cartId_productId_key";

-- DropIndex
DROP INDEX "orders"."Order_idempotencyKey_key";

-- DropIndex
DROP INDEX "orders"."OrderStatusHistory_orderId_idx";

-- AlterTable
ALTER TABLE "orders"."Cart" DROP COLUMN "guestToken",
ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "guestTokenHash" TEXT;

-- AlterTable
ALTER TABLE "orders"."CartItem" DROP COLUMN "productId",
ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "variantId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "orders"."Order" ADD COLUMN     "etaMaxDays" INTEGER NOT NULL,
ADD COLUMN     "etaMinDays" INTEGER NOT NULL,
ADD COLUMN     "expiresAt" TIMESTAMP(3) NOT NULL;

-- AlterTable
ALTER TABLE "orders"."OrderItem" DROP COLUMN "name",
ADD COLUMN     "format" TEXT NOT NULL,
ADD COLUMN     "imageUrl" TEXT,
ADD COLUMN     "isbn13" TEXT NOT NULL,
ADD COLUMN     "language" TEXT NOT NULL,
ADD COLUMN     "slug" TEXT NOT NULL,
ADD COLUMN     "title" TEXT NOT NULL,
ADD COLUMN     "variantId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "orders"."OrderStatusHistory" DROP COLUMN "note",
DROP COLUMN "status",
ADD COLUMN     "fromStatus" "orders"."OrderStatus",
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "toStatus" "orders"."OrderStatus" NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "Cart_guestTokenHash_key" ON "orders"."Cart"("guestTokenHash");

-- CreateIndex
CREATE INDEX "Cart_updatedAt_idx" ON "orders"."Cart"("updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CartItem_cartId_variantId_key" ON "orders"."CartItem"("cartId", "variantId");

-- CreateIndex
CREATE INDEX "Order_status_expiresAt_idx" ON "orders"."Order"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_userId_idempotencyKey_key" ON "orders"."Order"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "OrderItem_orderId_idx" ON "orders"."OrderItem"("orderId");

-- CreateIndex
CREATE INDEX "OrderStatusHistory_orderId_createdAt_idx" ON "orders"."OrderStatusHistory"("orderId", "createdAt");

-- Order numbers "CMD-00123" (formatted by order-service; a rolled-back checkout leaves a gap, which is fine).
CREATE SEQUENCE "orders"."order_number_seq" START 1;

-- A cart belongs to exactly one customer or one guest.
ALTER TABLE "orders"."Cart" ADD CONSTRAINT "Cart_one_owner_check" CHECK (num_nonnulls("userId", "guestTokenHash") = 1);
ALTER TABLE "orders"."CartItem" ADD CONSTRAINT "CartItem_quantity_check" CHECK ("quantity" > 0);

-- Money (integer XAF, U2): never negative, and the total is always subtotal + delivery.
ALTER TABLE "orders"."Order" ADD CONSTRAINT "Order_money_check"
  CHECK ("subtotalXaf" >= 0 AND "shippingFeeXaf" >= 0 AND "totalXaf" = "subtotalXaf" + "shippingFeeXaf");
ALTER TABLE "orders"."OrderItem" ADD CONSTRAINT "OrderItem_line_check" CHECK ("quantity" > 0 AND "unitPriceXaf" >= 0);

-- catalog: a reservation holds at least one copy.
ALTER TABLE "catalog"."StockReservation" ADD CONSTRAINT "StockReservation_quantity_check" CHECK ("quantity" > 0);
