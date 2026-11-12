import { Module } from "@nestjs/common";
import { CategoryController } from "./category.controller";
import { PrismaService } from "./prisma.service";

@Module({
  controllers: [CategoryController],
  providers: [PrismaService],
})
export class AppModule {}
