import { Module } from "@nestjs/common";
import { ClientsModule } from "@nestjs/microservices";
import { grpcClient, PrismaService } from "@repo/service-kit";
import { ChatController } from "./chat";
import { ChatHub } from "./hub";

// product (product context), order (the customer's own order as context), auth (customer name, assignee check).
@Module({
  imports: [ClientsModule.registerAsync([grpcClient("product", "PRODUCT_SERVICE_URL", 5002), grpcClient("order", "ORDER_SERVICE_URL", 5003), grpcClient("auth", "AUTH_SERVICE_URL", 5001)])],
  controllers: [ChatController],
  providers: [PrismaService, ChatHub],
})
export class AppModule {}
