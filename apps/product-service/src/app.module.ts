import { Module } from "@nestjs/common";
import { PrismaService } from "@repo/service-kit";
import { CategoryController } from "./category.controller";
import { ProductController } from "./product.controller";

@Module({
  controllers: [CategoryController, ProductController],
  providers: [PrismaService],
})
export class AppModule {}
