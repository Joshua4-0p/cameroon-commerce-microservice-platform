import { Module } from "@nestjs/common";
import { ClientsModule, Transport } from "@nestjs/microservices";
import { protoPath } from "@repo/proto";
import { outboxRelay, PrismaService, Rabbit } from "@repo/service-kit";
import { CampayClient } from "./campay";
import { OrderEvents, PaymentController } from "./payments";

@Module({
  imports: [
    // order-service: the order to pay (owner, amount, status). The order is paid through the payment.succeeded event. Async so the URL is read after .env loads.
    ClientsModule.registerAsync([
      {
        name: "order",
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            package: "order",
            protoPath: protoPath("order"),
            url: process.env.ORDER_SERVICE_URL ?? "localhost:5003",
            loader: { keepCase: false, longs: Number, defaults: true, oneofs: false },
          },
        }),
      },
    ]),
  ],
  controllers: [PaymentController],
  // CAMPAY_* checked here: a test amount against the live API (or missing credentials) stops the service at startup (R5).
  // Rabbit + the payments outbox relay (payment.succeeded / payment.failed) and the consumer of order-service's answers (R2).
  providers: [PrismaService, Rabbit, outboxRelay("payments"), OrderEvents, { provide: CampayClient, useFactory: () => new CampayClient(process.env) }],
})
export class AppModule {}
