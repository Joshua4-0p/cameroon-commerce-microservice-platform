import { Module } from "@nestjs/common";
import { ClientsModule } from "@nestjs/microservices";
import { grpcClient, PrismaService, Rabbit } from "@repo/service-kit";
import { EmailSender } from "./email";
import { NotificationController, StaffDirectory } from "./notifications";

@Module({
  imports: [
    // auth-service: the staff list (roles, locale, email) to route notifications. Async so the URL is read after .env loads.
    ClientsModule.registerAsync([grpcClient("auth", "AUTH_SERVICE_URL", 5001)]),
  ],
  controllers: [NotificationController],
  providers: [PrismaService, Rabbit, StaffDirectory, EmailSender],
})
export class AppModule {}
