import { Module } from "@nestjs/common";
import { ClientsModule } from "@nestjs/microservices";
import { grpcClient, outboxRelay, PrismaService, Rabbit } from "@repo/service-kit";
import { CampayClient } from "./campay";
import { OrderEvents, PaymentController } from "./payments";

@Module({
  imports: [
    // order-service: the order to pay (owner, amount, status). The order is paid through the payment.succeeded event. Async so the URL is read after .env loads.
    ClientsModule.registerAsync([grpcClient("order", "ORDER_SERVICE_URL", 5003)]),
  ],
  controllers: [PaymentController],
  // CAMPAY_* checked here: a test amount against the live API (or missing credentials) stops the service at startup (R5).
  // Rabbit + the payments outbox relay (payment.succeeded / payment.failed) and the consumer of order-service's answers (R2).
  providers: [PrismaService, Rabbit, outboxRelay("payments"), OrderEvents, { provide: CampayClient, useFactory: () => new CampayClient(process.env) }],
})
export class AppModule {}
