import { Module } from "@nestjs/common";
import { PrismaService } from "@repo/service-kit";
import { CategoryController } from "./category.controller";
import { ImportController } from "./import.controller";
import { ImportWorker } from "./import.worker";
import { InventoryController } from "./inventory.controller";
import { ProductController } from "./product.controller";

@Module({
  controllers: [CategoryController, ProductController, InventoryController, ImportController],
  providers: [PrismaService, ImportWorker],
})
export class AppModule {}
