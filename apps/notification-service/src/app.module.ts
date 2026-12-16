import { Module } from "@nestjs/common";
import { ClientsModule, Transport } from "@nestjs/microservices";
import { protoPath } from "@repo/proto";
import { PrismaService, Rabbit } from "@repo/service-kit";
import { EmailSender } from "./email";
import { NotificationController, StaffDirectory } from "./notifications";

@Module({
  imports: [
    // auth-service: the staff list (roles, locale, email) to route notifications. Async so the URL is read after .env loads.
    ClientsModule.registerAsync([
      {
        name: "auth",
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            package: "auth",
            protoPath: protoPath("auth"),
            url: process.env.AUTH_SERVICE_URL ?? "localhost:5001",
            loader: { keepCase: false, longs: Number, defaults: true, oneofs: false },
          },
        }),
      },
    ]),
  ],
  controllers: [NotificationController],
  providers: [PrismaService, Rabbit, StaffDirectory, EmailSender],
})
export class AppModule {}
