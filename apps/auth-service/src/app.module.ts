import { Module } from "@nestjs/common";
import { PrismaService } from "@repo/service-kit";
import { AuthController } from "./auth.controller";
import { StaffController } from "./staff.controller";

@Module({
  controllers: [AuthController, StaffController],
  providers: [PrismaService],
})
export class AppModule {}
