import { Module } from "@nestjs/common";
import { ClientsModule } from "@nestjs/microservices";
import { grpcClient, outboxRelay, PrismaService, Rabbit } from "@repo/service-kit";
import { AddressController } from "./addresses";
import { AdminOrderController } from "./admin";
import { CartController } from "./cart";
import { LocationController } from "./locations";
import { OrderController, OrderSweeper, PaymentEvents } from "./orders";
import { ShippingController } from "./shipping";

@Module({
  imports: [
    // product-service: variant prices/stock for the cart, stock reservations for checkout. Async so the URL is read after .env loads.
    ClientsModule.registerAsync([grpcClient("product", "PRODUCT_SERVICE_URL", 5002)]),
  ],
  controllers: [LocationController, ShippingController, AddressController, CartController, OrderController, AdminOrderController],
  // Rabbit + the orders outbox relay (order.created, order.status_changed, order.payment_rejected) and the payment.succeeded consumer (R2).
  providers: [PrismaService, Rabbit, outboxRelay("orders"), OrderSweeper, PaymentEvents, OrderController],
})
export class AppModule {}
