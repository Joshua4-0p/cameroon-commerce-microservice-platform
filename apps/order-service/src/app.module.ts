import { Module } from "@nestjs/common";
import { ClientsModule, Transport } from "@nestjs/microservices";
import { protoPath } from "@repo/proto";
import { outboxRelay, PrismaService, Rabbit } from "@repo/service-kit";
import { AddressController } from "./addresses";
import { AdminOrderController } from "./admin";
import { CartController } from "./cart";
import { LocationController } from "./locations";
import { OrderController, OrderSweeper, PaymentEvents } from "./orders";
import { ShippingController } from "./shipping";

@Module({
  imports: [
    // product-service: variant prices/stock for the cart, stock reservations for checkout. Async so the URL is read after .env loads.
    ClientsModule.registerAsync([
      {
        name: "product",
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            package: "product",
            protoPath: protoPath("product"),
            url: process.env.PRODUCT_SERVICE_URL ?? "localhost:5002",
            loader: { keepCase: false, longs: Number, defaults: true, oneofs: false },
          },
        }),
      },
    ]),
  ],
  controllers: [LocationController, ShippingController, AddressController, CartController, OrderController, AdminOrderController],
  // Rabbit + the orders outbox relay (order.created, order.status_changed, order.payment_rejected) and the payment.succeeded consumer (R2).
  providers: [PrismaService, Rabbit, outboxRelay("orders"), OrderSweeper, PaymentEvents, OrderController],
})
export class AppModule {}
