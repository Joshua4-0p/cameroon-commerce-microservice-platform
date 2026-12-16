import { Module } from "@nestjs/common";
import { outboxRelay, PrismaService, Rabbit } from "@repo/service-kit";
import { CategoryController } from "./category.controller";
import { ImportController } from "./import.controller";
import { ImportWorker } from "./import.worker";
import { InventoryController } from "./inventory.controller";
import { ProductController } from "./product.controller";
import { ReservationController, ReservationSweeper } from "./reservations";

@Module({
  controllers: [CategoryController, ProductController, InventoryController, ImportController, ReservationController],
  // Rabbit + the catalog outbox relay (stock.low/out, import.completed, the import work queue) (R2).
  providers: [PrismaService, Rabbit, outboxRelay("catalog"), ImportWorker, ReservationSweeper],
})
export class AppModule {}
