import { Module } from "@nestjs/common";
import { CategoryController } from "./category.controller";
import { PrismaService } from "@repo/service-kit";

@Module({
  controllers: [CategoryController],
  providers: [PrismaService],
})
export class AppModule {}
