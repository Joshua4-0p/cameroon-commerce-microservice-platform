import { Module } from "@nestjs/common";
import { PrismaService } from "@repo/service-kit";
import { CategoryController } from "./category.controller";
import { ImportController } from "./import.controller";
import { ImportWorker } from "./import.worker";
import { InventoryController } from "./inventory.controller";
import { ProductController } from "./product.controller";
import { ReservationController, ReservationSweeper } from "./reservations";

@Module({
  controllers: [CategoryController, ProductController, InventoryController, ImportController, ReservationController],
  providers: [PrismaService, ImportWorker, ReservationSweeper],
})
export class AppModule {}
